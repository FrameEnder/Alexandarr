//! Path checks, disk helpers and the chunk frame format shared by uploads and downloads.
use crate::error::{AppError, Res};
use std::{
    fs::File,
    io,
    os::unix::fs::FileExt,
    path::{Path, PathBuf},
};

/// Files move in pieces of this size, each with its own SHA-256.
pub const CHUNK: u64 = 8 * 1024 * 1024;
/// Frame header: file index (u32), chunk index (u32), length (u32), SHA-256 (32 bytes). Big endian.
pub const FRAME: usize = 44;

pub fn chunks_in(size: u64, chunk: u64) -> u64 { size.div_ceil(chunk) }

pub fn chunk_len(size: u64, chunk: u64, i: u64) -> Option<u64> {
    (i < chunks_in(size, chunk)).then(|| (size - i * chunk).min(chunk))
}

pub fn frame_header(file: u32, chunk: u32, len: u32, hash: &[u8]) -> [u8; FRAME] {
    let mut h = [0u8; FRAME];
    h[..4].copy_from_slice(&file.to_be_bytes());
    h[4..8].copy_from_slice(&chunk.to_be_bytes());
    h[8..12].copy_from_slice(&len.to_be_bytes());
    h[12..].copy_from_slice(hash);
    h
}

/// Accepts only plain relative paths, so nothing can be written outside its folder.
pub fn clean_path(p: &str) -> Res<String> {
    let p = p.replace('\\', "/");
    let bad = || AppError::bad(format!("The path {p:?} can't be used."));
    if p.is_empty() || p.len() > 1024 || p.starts_with('/') { return Err(bad()); }
    for c in p.split('/') {
        let drive = c.len() == 2 && c.ends_with(':');
        if c.is_empty() || c == "." || c == ".." || c.len() > 255 || drive || c.chars().any(|c| c.is_control()) { return Err(bad()); }
    }
    Ok(p)
}

/// A folder name that is safe on every system.
pub fn slug(s: &str) -> String {
    let t: String = s.chars().map(|c| if c.is_alphanumeric() || " -_.,'!()[]&+".contains(c) { c } else { ' ' }).collect();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    let t: String = t.trim_matches(|c| c == '.' || c == ' ').chars().take(80).collect();
    if t.trim().is_empty() { "Untitled".into() } else { t.trim().to_string() }
}

pub fn free_space(p: &Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(p.as_os_str().as_bytes()).ok()?;
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut s) } != 0 { return None; }
    Some((s.f_bavail as u64 * s.f_frsize as u64, s.f_blocks as u64 * s.f_frsize as u64))
}

/// Flushes everything written to the file system that holds `p`.
pub fn sync_fs(p: &Path) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    let f = File::open(p)?;
    if unsafe { libc::syncfs(f.as_raw_fd()) } != 0 { return Err(io::Error::last_os_error()); }
    Ok(())
}

pub fn read_at(path: &Path, off: u64, len: usize) -> io::Result<Vec<u8>> {
    let f = File::open(path)?;
    let mut b = vec![0u8; len];
    f.read_exact_at(&mut b, off)?;
    Ok(b)
}

pub fn write_at(path: &Path, off: u64, data: &[u8]) -> io::Result<()> {
    let open = || std::fs::OpenOptions::new().write(true).create(true).truncate(false).open(path);
    let f = match open() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            std::fs::create_dir_all(path.parent().unwrap())?;
            open()?
        }
        r => r?,
    };
    f.write_all_at(data, off)
}

/// Copies len bytes between files. On Btrfs and XFS the kernel shares the blocks instead of copying them.
pub fn copy_range(src: &Path, src_off: u64, dst: &Path, dst_off: u64, len: u64) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    let from = File::open(src)?;
    let open = || std::fs::OpenOptions::new().write(true).create(true).truncate(false).open(dst);
    let to = match open() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => { std::fs::create_dir_all(dst.parent().unwrap())?; open()? }
        r => r?,
    };
    let (mut a, mut b, mut left) = (src_off as i64, dst_off as i64, len);
    while left > 0 {
        let n = unsafe { libc::copy_file_range(from.as_raw_fd(), &mut a, to.as_raw_fd(), &mut b, left as usize, 0) };
        if n > 0 { left -= n as u64; continue; }
        if n == 0 { return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the source file is shorter than expected")); }
        let e = io::Error::last_os_error();
        match e.raw_os_error() {
            // Different file systems, or a kernel or file system without it: copy by hand.
            Some(libc::EXDEV | libc::ENOSYS | libc::EOPNOTSUPP | libc::EINVAL) => {
                let mut buf = vec![0u8; left.min(1 << 20) as usize];
                while left > 0 {
                    let n = left.min(buf.len() as u64) as usize;
                    from.read_exact_at(&mut buf[..n], a as u64)?;
                    to.write_all_at(&buf[..n], b as u64)?;
                    a += n as i64; b += n as i64; left -= n as u64;
                }
            }
            Some(libc::EINTR) => {}
            _ => return Err(e),
        }
    }
    Ok(())
}

pub fn sha256(b: &[u8]) -> [u8; 32] {
    ring::digest::digest(&ring::digest::SHA256, b).as_ref().try_into().unwrap()
}

/// Streams part of a file from a blocking thread.
pub fn stream(path: PathBuf, mut off: u64, mut len: u64) -> axum::body::Body {
    let (tx, rx) = tokio::sync::mpsc::channel::<io::Result<bytes::Bytes>>(4);
    tokio::task::spawn_blocking(move || {
        while len > 0 {
            let n = len.min(1 << 20) as usize;
            let r = read_at(&path, off, n).map(bytes::Bytes::from);
            let stop = r.is_err();
            if tx.blocking_send(r).is_err() || stop { return; }
            off += n as u64;
            len -= n as u64;
        }
    });
    axum::body::Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths() {
        for ok in ["a", "a/b.txt", "data\\x.pak", "Ünï/ゲーム.rom", "..a/b.."] { assert!(clean_path(ok).is_ok(), "{ok}"); }
        for bad in ["", "/a", "../a", "a/../b", "a//b", "a/.", "C:/x", "a\0b", "\\\\srv\\x", "a/"] { assert!(clean_path(bad).is_err(), "{bad:?}"); }
    }
    #[test]
    fn chunk_math() {
        assert_eq!(chunks_in(0, 8), 0);
        assert_eq!(chunks_in(8, 8), 1);
        assert_eq!(chunk_len(9, 8, 1), Some(1));
        assert_eq!(chunk_len(9, 8, 2), None);
    }
}
