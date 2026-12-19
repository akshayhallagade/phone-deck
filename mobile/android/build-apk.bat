@echo off
:: Builds the Phone Deck Android app and copies it to dist\PhoneDeck.apk (the top folder)
:: Needs Android Studio (or the Android SDK + JDK 17/21) installed.
setlocal
cd /d "%~dp0"

if "%JAVA_HOME%"=="" if exist "C:\Program Files\Android\Android Studio\jbr\bin\java.exe" set "JAVA_HOME=C:\Program Files\Android\Android Studio\jbr"
if "%JAVA_HOME%"=="" (
  echo JAVA_HOME is not set and Android Studio's JDK was not found. Install Android Studio first.
  exit /b 1
)

set "SDK=%ANDROID_HOME%"
if "%SDK%"=="" set "SDK=%LOCALAPPDATA%\Android\Sdk"
if not exist "%SDK%" (
  echo Android SDK not found at %SDK%. Open Android Studio once to install it.
  exit /b 1
)
set "SDKESC=%SDK:\=\\%"
> local.properties echo sdk.dir=%SDKESC%

call "%~dp0gradlew.bat" --no-daemon assembleRelease
if errorlevel 1 exit /b 1

if not exist ..\..\dist mkdir ..\..\dist
copy /y app\build\outputs\apk\release\app-release.apk ..\..\dist\PhoneDeck.apk >nul
echo.
echo Built ..\..\dist\PhoneDeck.apk
echo Phones can download it from http://YOUR-PC-IP:8765/app.apk while Phone Deck is running.
