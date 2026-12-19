@echo off
setlocal
set "MANUAL_PYTHON=%~dp0.venv-ocr\Scripts\pythonw.exe"
if not exist "%MANUAL_PYTHON%" (
    echo No se encontro el entorno de escaneo .venv-ocr.
    pause
    exit /b 1
)
start "" "%MANUAL_PYTHON%" "%~dp0scripts\escanear-manual.pyw"
