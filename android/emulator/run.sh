#!/usr/bin/env bash
# Started by .github/workflows/android-emulator.yml, with an emulator running.
mkdir -p out roms/SNES roms/PSX
export ALEXANDARR_DATA=$PWD/out/data ALEXANDARR_LIBRARY=$PWD/out/library ALEXANDARR_ADMIN_USER=bob ALEXANDARR_ADMIN_PASSWORD=correct-horse
server/target/debug/alexandarr > out/server.log 2>&1 &
server=$!
fill() { head -c "$2" /dev/urandom > "roms/$1"; }
fill "Pick One (USA).sfc" 300000; fill "Pick Two (USA).sfc" 20000000; fill "SNES/Tale (USA).sfc" 70000
fill "PSX/Race (USA).cue" 90; fill "PSX/Race (USA) (Track 1).bin" 9000000; fill "PSX/Race (USA) (Track 2).bin" 500; fill readme.txt 20
adb shell mkdir -p /sdcard/AAGames
# Storage can refuse files for a moment after the emulator starts.
adb shell 'until [ -d /sdcard/Download ]; do sleep 1; done'
for i in 1 2 3 4 5; do adb shell rm -rf /sdcard/AAROMs; adb push roms /sdcard/AAROMs > /dev/null && break; sleep 5; done
adb install android/app/build/outputs/apk/debug/app-debug.apk
adb shell pm grant io.github.frameender.alexandarr android.permission.POST_NOTIFICATIONS
adb shell am start -n io.github.frameender.alexandarr/.MainActivity
sleep 8
NODE_PATH=$PWD/android/emulator/node_modules node android/emulator/drive.js; code=$?
[ $code = 0 ] || { echo '--- server log, last lines'; tail -40 out/server.log; }
timeout 60 adb logcat -d | grep -iE 'alexandarr|AndroidRuntime|ActivityTaskManager|lowmemorykiller|chromium' | tail -300 > out/logcat.txt
[ $code = 0 ] || grep -iE 'FATAL|alexandarr|crash|died|kill' out/logcat.txt | tail -40
got="$(timeout 120 adb shell 'cat "/sdcard/AAGames/Pick Two/Pick Two (USA).sfc" | sha256sum' | cut -c1-64)"
want="$(sha256sum "roms/Pick Two (USA).sfc" | cut -c1-64)"
if [ $code = 0 ] && [ "$got" != "$want" ]; then echo "The downloaded file differs"; adb shell ls -laR /sdcard/AAGames; code=1; fi
kill $server
rm -rf out/data out/library
exit $code
