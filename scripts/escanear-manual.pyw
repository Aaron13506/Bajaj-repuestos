import csv
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from tkinter.scrolledtext import ScrolledText

from capturas_manual import usable_capture


SCANNER = Path(__file__).resolve().with_name("calibrar-manual.py")
PACKAGE = "com.johnmarin.manualesmotos"
DEFAULT_OUTPUT = Path.home() / "Documents" / "Manuales escaneados"
LOCAL_APP_DATA = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
SCAN_STORAGE = LOCAL_APP_DATA / "Bajaj-repuestos" / "Escaneos"
HIDDEN_PROCESS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def find_adb():
    local = Path.home() / "Downloads" / "platform-tools" / "adb.exe"
    if local.is_file():
        return local
    installed = shutil.which("adb.exe")
    return Path(installed) if installed else None


def saved_page_count(folder):
    if folder is None:
        return None
    try:
        total = json.loads((folder / "escaneo.json").read_text(encoding="utf-8"))["total"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return total if type(total) is int and total > 0 else None


def completed_scan(folder):
    total = saved_page_count(folder)
    return total is not None and all(
        usable_capture(folder / f"pagina-{number:03}.png") is not None for number in range(1, total + 1)
    )


def valid_name(name):
    reserved = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$",
                *(f"{prefix}{number}" for prefix in ("COM", "LPT") for number in range(1, 10))}
    return bool(name and not name.endswith(".") and not re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
                and name.split(".", 1)[0].strip().upper() not in reserved)


def publish_pdf(source, destination, overwrite):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".exportar-manual-", dir=destination.parent) as directory:
        pending = Path(directory) / destination.name
        shutil.copyfile(source, pending)
        if overwrite:
            pending.replace(destination)
        else:
            pending.rename(destination)


class ScannerWindow:
    def __init__(self, root):
        self.root = root
        self.name = tk.StringVar()
        self.pages = tk.StringVar()
        self.destination = tk.StringVar()
        self.reference_label = tk.StringVar(value="Verificación por dos lecturas OCR")
        self.status = tk.StringVar(value="Abre el manual en el teléfono y deja el visor visible.")
        self.base_folder = DEFAULT_OUTPUT
        self.saved_folder = None
        self.reference = None
        self.result = None
        self.result_pdf = None
        self.working = False
        self.close_after_job = False
        self.current_dir = None
        self.events = queue.Queue()

        root.title("Escanear manual")
        root.minsize(640, 350)
        root.option_add("*Font", ("Segoe UI", 10))
        root.protocol("WM_DELETE_WINDOW", self.close)
        panel = ttk.Frame(root, padding=20)
        panel.pack(fill="both", expand=True)
        panel.columnconfigure(0, weight=1)
        panel.rowconfigure(8, weight=1)

        ttk.Label(panel, text="Escanear manual", font=("Segoe UI", 20, "bold")).grid(sticky="w")
        actions = ttk.Frame(panel)
        actions.grid(row=1, sticky="ew", pady=(10, 16))
        self.launch_button = ttk.Button(actions, text="Abrir Manuales Motos", command=self.open_android)
        self.launch_button.pack(side="left")
        self.saved_button = ttk.Button(actions, text="Abrir escaneo guardado…", command=self.open_saved)
        self.saved_button.pack(side="left", padx=(8, 0))
        self.new_button = ttk.Button(actions, text="Nuevo escaneo", command=self.new_scan)

        ttk.Label(panel, text="Nombre del manual").grid(row=2, sticky="w")
        self.name_entry = ttk.Entry(panel, textvariable=self.name)
        self.name_entry.grid(row=3, sticky="ew", pady=(4, 8))
        self.name_entry.bind("<Return>", lambda _: self.start() if not self.working else None)
        page_count = ttk.Frame(panel)
        page_count.grid(row=4, sticky="ew", pady=(0, 8))
        ttk.Label(page_count, text="Total de páginas").pack(side="left")
        self.page_entry = ttk.Entry(page_count, textvariable=self.pages, width=7)
        self.page_entry.pack(side="left", padx=8)
        self.page_entry.bind("<Return>", lambda _: self.start() if not self.working else None)
        ttk.Label(page_count, text="Déjalo vacío para detectarlo automáticamente.").pack(side="left")
        destination = ttk.Frame(panel)
        destination.grid(row=5, sticky="ew", pady=(0, 6))
        ttk.Label(destination, textvariable=self.destination, wraplength=515).pack(side="left", fill="x", expand=True)
        self.folder_button = ttk.Button(destination, text="Carpeta del PDF…", command=self.select_folder)
        self.folder_button.pack(side="right", padx=(8, 0))
        reference = ttk.Frame(panel)
        reference.grid(row=6, sticky="ew", pady=(0, 12))
        ttk.Label(reference, textvariable=self.reference_label, wraplength=515).pack(side="left", fill="x", expand=True)
        self.reference_button = ttk.Button(reference, text="PDF de referencia…", command=self.select_reference)
        self.reference_button.pack(side="right", padx=(8, 0))
        self.clear_reference_button = ttk.Button(reference, text="Quitar", command=self.clear_reference)

        ttk.Label(panel, textvariable=self.status, wraplength=610).grid(row=7, sticky="w", pady=(0, 4))
        self.log = ScrolledText(panel, height=7, wrap="word", state="disabled", font=("Segoe UI", 9))
        self.log.grid(row=8, sticky="nsew")
        self.log.grid_remove()
        self.progress = ttk.Progressbar(panel, mode="determinate")
        self.progress.grid(row=9, sticky="ew", pady=(8, 12))
        self.progress.grid_remove()
        footer = ttk.Frame(panel)
        footer.grid(row=10, sticky="ew")
        self.start_button = tk.Button(footer, text="Escanear y hacer OCR", command=self.start,
                                      background="#1856B4", foreground="white", activebackground="#15458D",
                                      activeforeground="white", disabledforeground="#D3DAE6", relief="flat",
                                      padx=12, pady=5)
        self.start_button.pack(side="left")
        self.stop_button = ttk.Button(footer, text="Detener", command=self.stop, state="disabled")
        self.stop_button.pack(side="left", padx=(8, 0))
        self.pdf_button = ttk.Button(footer, text="Abrir PDF", command=self.open_pdf, state="disabled")
        self.pdf_button.pack(side="right")
        self.codes_button = ttk.Button(footer, text="Ver códigos", command=self.open_codes, state="disabled")
        self.codes_button.pack(side="right", padx=(0, 8))
        self.name.trace_add("write", self.name_changed)
        self.name_entry.focus_set()
        self.refresh()
        root.after(100, self.poll)

    def manual_name(self):
        name = self.name.get().strip()
        return name[:-4].rstrip() if name.lower().endswith(".pdf") else name

    def pdf_destination(self):
        name = self.manual_name()
        return self.base_folder / f"{name}.pdf" if valid_name(name) else None

    def name_changed(self, *_):
        self.result = None
        self.result_pdf = None
        name = self.name.get().strip()
        if name and self.pdf_destination() is None:
            self.status.set("Escribe un nombre válido para el PDF del manual.")
        elif self.saved_folder:
            self.status.set(f"Escaneo guardado · {self.saved_folder.name}")
        else:
            self.status.set("Abre el manual en el teléfono y deja el visor visible.")
        self.refresh()

    def refresh(self):
        pdf = self.pdf_destination()
        folder = self.saved_folder or (SCAN_STORAGE / pdf.stem if pdf else None)
        self.destination.set(str(pdf or self.base_folder))
        if completed_scan(folder):
            action = "Hacer OCR y verificar"
        elif folder and (folder / "escaneo.json").is_file():
            action = "Reanudar y hacer OCR"
        else:
            action = "Escanear y hacer OCR"
        self.start_button.configure(text=action, state="normal" if pdf and not self.working else "disabled")
        available = self.result if not self.working else None
        pdf_ready = not self.working and self.result_pdf and self.result_pdf.is_file()
        self.pdf_button.configure(state="normal" if pdf_ready else "disabled")
        self.codes_button.configure(state="normal" if available and (available / "manual-codigos.csv").is_file() else "disabled")

    def open_android(self):
        adb = find_adb()
        if adb is None:
            messagebox.showerror("ADB", "No encontré adb.exe en Descargas\\platform-tools ni en PATH.", parent=self.root)
            return
        self.launch_button.configure(state="disabled")

        def launch():
            try:
                result = subprocess.run([str(adb), "-d", "shell", "am", "start", "-a", "android.intent.action.MAIN",
                                         "-c", "android.intent.category.LAUNCHER", "-p", PACKAGE],
                                        capture_output=True, text=True, encoding="utf-8", errors="replace",
                                        timeout=15, creationflags=HIDDEN_PROCESS)
                output = (result.stdout + result.stderr).strip()
                if result.returncode or "Error:" in output:
                    raise RuntimeError(output or "No se pudo abrir la app.")
                self.events.put(("android", "Selecciona el manual en el teléfono."))
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
                self.events.put(("android", f"No se pudo abrir la app. {error}"))

        threading.Thread(target=launch, daemon=True).start()

    def select_folder(self):
        initial = self.base_folder if self.base_folder.is_dir() else self.base_folder.parent
        chosen = filedialog.askdirectory(title="Carpeta donde se guardará el PDF", initialdir=initial, parent=self.root)
        if chosen:
            self.base_folder = Path(chosen)
            self.refresh()

    def open_saved(self):
        initial = self.saved_folder or (SCAN_STORAGE if SCAN_STORAGE.is_dir() else self.base_folder)
        chosen = filedialog.askdirectory(title="Abre la carpeta que contiene escaneo.json", initialdir=initial,
                                         parent=self.root)
        if not chosen:
            return
        folder = Path(chosen)
        if not (folder / "escaneo.json").is_file():
            messagebox.showerror("Escaneo guardado", "La carpeta no contiene escaneo.json.", parent=self.root)
            return
        self.saved_folder = folder
        self.pages.set("")
        self.name.set(folder.name)
        self.new_button.pack(side="left", padx=(8, 0))
        self.result = folder
        self.result_pdf = folder / "manual-ocr.pdf"
        if completed_scan(folder):
            self.status.set("Escaneo guardado. Puedes hacer OCR y verificarlo sin conectar el teléfono.")
        self.refresh()

    def new_scan(self):
        self.saved_folder = None
        self.new_button.pack_forget()
        self.pages.set("")
        self.name.set("")
        self.name_entry.focus_set()

    def select_reference(self):
        chosen = filedialog.askopenfilename(title="PDF original con texto, si lo tienes",
                                            filetypes=[("PDF", "*.pdf")], parent=self.root)
        if chosen:
            self.reference = Path(chosen)
            self.reference_label.set(self.reference.name)
            self.reference_button.configure(text="Cambiar referencia…")
            self.clear_reference_button.pack(side="right", padx=(8, 0))

    def clear_reference(self):
        self.reference = None
        self.reference_label.set("Verificación por dos lecturas OCR")
        self.reference_button.configure(text="PDF de referencia…")
        self.clear_reference_button.pack_forget()

    def start(self):
        destination = self.pdf_destination()
        if destination is None:
            return
        output = self.saved_folder or SCAN_STORAGE / destination.stem
        page_text = self.pages.get().strip()
        try:
            total = int(page_text) if page_text else None
            if page_text and (not page_text.isdecimal() or total < 1):
                raise ValueError
        except ValueError:
            messagebox.showerror("Total de páginas", "Escribe un número entero mayor que cero o deja el campo vacío.",
                                 parent=self.root)
            self.page_entry.focus_set()
            return
        saved_total = saved_page_count(output)
        if total is not None and saved_total is not None and total != saved_total:
            messagebox.showerror("Total de páginas", f"El escaneo guardado tiene {saved_total} páginas. "
                                 "Usa ese total para reanudarlo o elige otro nombre para iniciar un escaneo.",
                                 parent=self.root)
            return
        offline = completed_scan(output)
        adb = None if offline else find_adb()
        if not offline and adb is None:
            messagebox.showerror("ADB", "Conecta el teléfono y coloca adb.exe en Descargas\\platform-tools.", parent=self.root)
            return
        overwrite = destination.is_file()
        if overwrite and not messagebox.askyesno("Reemplazar PDF", f"Ya existe {destination.name}. ¿Quieres reemplazarlo?",
                                                  parent=self.root):
            return
        self.current_dir = tempfile.TemporaryDirectory(prefix="escanear-manual-")
        self.cancel_file = Path(self.current_dir.name) / "detener"
        python = Path(sys.executable).with_name("python.exe")
        mode = "--solo-pdf" if offline else "--completo"
        command = [str(python), "-u", str(SCANNER), mode, "--salida", str(output), "--ocr", "--auditar-codigos",
                   "--cancelar-archivo", str(self.cancel_file)]
        if total is not None and not offline:
            command.extend(("--total-paginas", str(total)))
        if self.reference:
            command.extend(("--referencia-codigos", str(self.reference)))
        self.working = True
        self.set_controls("disabled")
        self.progress.grid()
        self.progress.configure(mode="determinate", value=0)
        self.log.grid()
        self.log.configure(state="normal")
        self.log.delete("1.0", "end")
        self.log.configure(state="disabled")
        self.status.set("Preparando el OCR…" if offline else "Conectando al visor del teléfono…")
        workdir = adb.parent if adb is not None else SCANNER.parent
        threading.Thread(target=self.run, args=(command, workdir, output, destination, overwrite), daemon=True).start()

    def set_controls(self, state):
        for widget in (self.launch_button, self.saved_button, self.new_button, self.name_entry, self.page_entry, self.folder_button,
                       self.reference_button, self.clear_reference_button):
            widget.configure(state=state)
        self.stop_button.configure(state="normal" if self.working else "disabled")
        self.refresh()

    def run(self, command, workdir, output, destination, overwrite):
        exported = None
        try:
            env = dict(os.environ, PYTHONIOENCODING="utf-8")
            with subprocess.Popen(command, cwd=workdir, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  text=True, encoding="utf-8", errors="replace", creationflags=HIDDEN_PROCESS) as process:
                for line in process.stdout:
                    self.events.put(("line", line.strip()))
                code = process.wait()
            if self.cancel_file.exists():
                code = 1
            if code == 0:
                publish_pdf(output / "manual-ocr.pdf", destination, overwrite)
                exported = destination
        except OSError as error:
            self.events.put(("line", str(error)))
            code = 1
        self.events.put(("done", (code, output, exported)))

    def poll(self):
        while not self.events.empty():
            kind, value = self.events.get_nowait()
            if kind == "line":
                self.update_progress(value)
            elif kind == "android":
                self.status.set(value)
                if not self.working:
                    self.launch_button.configure(state="normal")
            elif self.finish(*value):
                return
        self.root.after(100, self.poll)

    def update_progress(self, line):
        if line:
            self.log.configure(state="normal")
            self.log.insert("end", line + "\n")
            self.log.see("end")
            self.log.configure(state="disabled")
        if self.cancel_file.exists():
            return
        page = re.match(r"\[(\d+)/(\d+)\]", line)
        if page:
            number, total = map(int, page.groups())
            self.progress.configure(maximum=total, value=number)
            self.status.set(f"Escaneando el manual · {number} de {total} páginas")
        elif line.startswith(("Aplicando OCR", "Aplicando Tesseract")):
            self.progress.configure(mode="indeterminate")
            self.progress.start(12)
            self.status.set("Reconociendo texto en el PDF…")
        elif line.startswith("Cotejando el PDF de referencia"):
            self.status.set("Comprobando la referencia y recuperando el texto original…")
        elif line.startswith(("Contrastando los códigos", "Haciendo una segunda lectura")):
            self.status.set("Verificando los códigos de pieza…")

    def finish(self, code, output, exported):
        cancelled = self.cancel_file.exists()
        self.current_dir.cleanup()
        self.working = False
        self.progress.stop()
        self.progress.configure(mode="determinate", maximum=100, value=100 if code == 0 else 0)
        self.result = output
        self.result_pdf = exported or output / "manual-ocr.pdf"
        self.set_controls("normal")
        report = output / "manual-codigos.csv"
        if cancelled and code:
            self.status.set("Detenido. Las páginas guardadas permiten reanudar el escaneo.")
        elif code:
            self.codes_button.configure(state="disabled")
            self.status.set("El proceso se detuvo. Revisa el último mensaje para ver el motivo.")
        elif report.is_file():
            rows = read_report(report)
            review = sum(row["Estado"] == "Por revisar" for row in rows)
            method = rows[0]["Método"].lower() if rows else "OCR"
            self.status.set(f"Terminado · {len(rows) - review} códigos coinciden ({method}) · {review} por revisar")
        else:
            self.status.set("Terminado. El PDF está listo.")
        if code == 0:
            self.log.grid_remove()
        if self.close_after_job:
            self.root.destroy()
            return True
        return False

    def stop(self):
        self.cancel_file.touch()
        self.stop_button.configure(state="disabled")
        self.status.set("Deteniendo al terminar la página o fase actual…")

    def close(self):
        if self.working:
            self.close_after_job = True
            self.stop()
        else:
            self.root.destroy()

    def open_pdf(self):
        open_file(self.root, self.result_pdf)

    def open_codes(self):
        show_report(self.root, self.result)


def read_report(path):
    with path.open(encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file, delimiter=";"))


def open_file(parent, path):
    try:
        os.startfile(path)
    except OSError as error:
        messagebox.showerror("Abrir archivo", str(error), parent=parent)


def show_report(parent, folder):
    rows = read_report(folder / "manual-codigos.csv")
    window = tk.Toplevel(parent)
    window.title("Verificación de códigos")
    window.geometry("570x450")
    panel = ttk.Frame(window, padding=14)
    panel.pack(fill="both", expand=True)
    method = rows[0]["Método"] if rows else "Sin códigos detectados"
    ttk.Label(panel, text=f"Método de verificación · {method}").pack(anchor="w")
    only_review = tk.BooleanVar(value=any(row["Estado"] == "Por revisar" for row in rows))
    table_frame = ttk.Frame(panel)
    table = ttk.Treeview(table_frame, columns=("page", "code", "status"), show="headings", selectmode="browse")
    for column, label, width in (("page", "Página", 65), ("code", "Código", 180), ("status", "Estado", 135)):
        table.heading(column, text=label)
        table.column(column, width=width, stretch=column != "page")
    scroll = ttk.Scrollbar(table_frame, orient="vertical", command=table.yview)
    table.configure(yscrollcommand=scroll.set)
    scroll.pack(side="right", fill="y")
    table.pack(side="left", fill="both", expand=True)

    def populate():
        table.delete(*table.get_children())
        for row in rows:
            if not only_review.get() or row["Estado"] == "Por revisar":
                table.insert("", "end", values=(row["Página"], row["Código"], row["Estado"]))

    def open_page(_=None):
        selected = table.selection()
        if selected:
            number = int(table.item(selected[0], "values")[0])
            open_file(window, folder / f"pagina-{number:03}.png")

    ttk.Checkbutton(panel, text="Mostrar solo los códigos por revisar", variable=only_review,
                    command=populate).pack(anchor="w", pady=6)
    table_frame.pack(fill="both", expand=True)
    table.bind("<Double-1>", open_page)
    ttk.Button(panel, text="Abrir página", command=open_page).pack(anchor="w", pady=(8, 0))
    populate()


if __name__ == "__main__":
    root = tk.Tk()
    ScannerWindow(root)
    root.mainloop()
