@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "cargo_exe=cargo"
if not exist ".tools\cargo\bin\cargo.exe" goto run

set "CARGO_HOME=%CD%\.tools\cargo"
set "RUSTUP_HOME=%CD%\.tools\rustup"
set "gnu=x86_64-pc-windows-gnu"
rem SQLite uses GetTickCount64. Older MinGW headers default to Windows XP.
if not defined CFLAGS_x86_64_pc_windows_gnu set "CFLAGS_x86_64_pc_windows_gnu=-D_WIN32_WINNT=0x0A00"
set "bin=%RUSTUP_HOME%\toolchains\stable-%gnu%\lib\rustlib\%gnu%\bin"
set "cargo_exe=%CARGO_HOME%\bin\cargo.exe"
rem LLVM chooses its tool by the executable name.
if not exist "%CARGO_HOME%\bin\llvm-dlltool.exe" (
    copy /y "%bin%\llvm-ar.exe" "%CARGO_HOME%\bin\llvm-dlltool.exe" >nul || goto failed
)
set "PATH=%CARGO_HOME%\bin;%bin%\self-contained;%PATH%"
set "RUSTFLAGS=-C link-self-contained=yes -C linker=rust-lld -C linker-flavor=ld.lld -C dlltool=llvm-dlltool.exe"

:run
if "%~1"=="" (
    "%cargo_exe%" run --release --locked
) else (
    "%cargo_exe%" %*
)
set "result=%errorlevel%"
popd
exit /b %result%

:failed
popd
exit /b 1
