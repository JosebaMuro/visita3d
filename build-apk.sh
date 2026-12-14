#!/usr/bin/env bash
# Compila el APK sin Gradle: solo con las build-tools del SDK de Android.
set -euo pipefail
cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-/opt/android-sdk}
BT=$SDK/build-tools/35.0.0
JAR=$SDK/platforms/android-35/android.jar
OUT=build/apk
rm -rf "$OUT" && mkdir -p "$OUT"/{gen,classes,dex,assets/www}

npm run build
cp -r dist/. "$OUT/assets/www/"

"$BT/aapt2" compile --dir native/res -o "$OUT/res.zip"
"$BT/aapt2" link -I "$JAR" --manifest native/AndroidManifest.xml \
  --min-sdk-version 26 --target-sdk-version 34 \
  -A "$OUT/assets" --java "$OUT/gen" -o "$OUT/base.apk" "$OUT/res.zip"
javac --release 11 -nowarn -classpath "$JAR" -d "$OUT/classes" \
  $(find "$OUT/gen" native/src -name '*.java')
"$BT/d8" --release --lib "$JAR" --min-api 26 --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && zip -q -j ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

KS=${KEYSTORE:-native/debug.keystore}
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -storepass android -keypass android -alias visita3d \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Visita 3D" >/dev/null 2>&1
fi
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:android --key-pass pass:android --ks-key-alias visita3d \
  --out build/Visita3D.apk "$OUT/aligned.apk"
"$BT/apksigner" verify build/Visita3D.apk && ls -la build/Visita3D.apk
