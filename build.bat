@echo off
rem Builds the signed release APK and copies it to LudoOnline.apk in this folder.
setlocal
cd /d "%~dp0"
if not defined JAVA_HOME set "JAVA_HOME=C:\Program Files\Android\Android Studio\jbr"
call "%~dp0gradlew.bat" assembleRelease
if errorlevel 1 (
    echo.
    echo Build failed.
    exit /b 1
)
copy /y "%~dp0app\build\outputs\apk\release\app-release.apk" "%~dp0LudoOnline.apk" >nul
echo.
echo Done: %~dp0LudoOnline.apk
