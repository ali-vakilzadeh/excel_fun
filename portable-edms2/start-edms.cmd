@echo off
rem Starts PortableEDMS 2 on port 8090 from the folder this file lives in.
setlocal
cd /d "%~dp0"

if exist "bin/pocketbase.exe" goto havepb
echo bin/pocketbase.exe is missing.
echo Run tools/get-pocketbase.ps1 first:  powershell -File tools/get-pocketbase.ps1
pause
exit /b 1

:havepb
if exist "pb_data/edms-setup-done.txt" goto serve
echo First start. Create the PocketBase maintenance account (the superuser for http://this-pc:8090/_/).
echo Keep the e-mail and password with the sys admin.
set /p PB_EMAIL=E-mail:
set /p PB_PASS=Password (at least 10 characters):
"bin/pocketbase.exe" superuser upsert "%PB_EMAIL%" "%PB_PASS%" --dir=pb_data --hooksDir=pb_hooks --migrationsDir=pb_migrations
if errorlevel 1 goto setupfailed
set PB_PASS=
echo The maintenance account was created on %date% %time%.> "pb_data/edms-setup-done.txt"

:serve
"bin/pocketbase.exe" serve --http=0.0.0.0:8090 --dir=pb_data --hooksDir=pb_hooks --migrationsDir=pb_migrations --publicDir=pb_public
exit /b %errorlevel%

:setupfailed
echo Could not create the maintenance account. Start this file again and try another e-mail or password.
pause
exit /b 1
