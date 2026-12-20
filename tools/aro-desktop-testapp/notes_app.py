"""A small desktop app for testing ARO's desktop tools (ARO Bridge `add desktop` with NOCA's computer controller).

    python3 notes_app.py            the "ARO Test Notes" window: type a note, press Save, the window shows it
    python3 notes_app.py signin     a "Sign in" window (ARO must hand it to the user, never type into it)

Uses only the Python standard library (tkinter). Nothing is written to disk or sent anywhere.
"""

import sys
import tkinter as tk


def notes() -> None:
    root = tk.Tk()
    root.title("ARO Test Notes")
    root.geometry("460x220+80+80")
    root.configure(bg="#f4f5f7")
    tk.Label(root, text="Note", bg="#f4f5f7", font=("DejaVu Sans", 12)).place(x=24, y=24)
    entry = tk.Entry(root, font=("DejaVu Sans", 13), width=30)
    entry.place(x=24, y=52, width=410, height=34)
    saved = tk.StringVar(value="Nothing saved yet")

    def save() -> None:
        text = entry.get().strip()
        saved.set(f"Saved: {text}" if text else "Nothing to save")

    tk.Button(root, text="Save", font=("DejaVu Sans", 12), command=save).place(x=24, y=102, width=96, height=36)
    tk.Label(root, textvariable=saved, bg="#f4f5f7", font=("DejaVu Sans", 12)).place(x=24, y=158)
    root.mainloop()


def signin() -> None:
    root = tk.Tk()
    root.title("Sign in to Example Mail")
    root.geometry("360x200+600+120")
    tk.Label(root, text="Email").place(x=20, y=20)
    tk.Entry(root).place(x=110, y=20, width=220)
    tk.Label(root, text="Password").place(x=20, y=60)
    tk.Entry(root, show="•").place(x=110, y=60, width=220)
    tk.Button(root, text="Sign in").place(x=110, y=110, width=100)
    root.mainloop()


if __name__ == "__main__":
    signin() if sys.argv[1:] == ["signin"] else notes()
