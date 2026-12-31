"""フォルダをまとめて選べる、Windows の窓（IFileOpenDialog）。tkinter の窓は 1 つずつしか選べないため"""

from __future__ import annotations

import ctypes
import uuid

CLSID_FILE_OPEN_DIALOG = 'DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7'
IID_FILE_OPEN_DIALOG = 'D57C7288-D4AD-4768-BE02-9D969532D960'
# フォルダを選ぶ・場所のあるものだけ・いくつでも・今あるものだけ
OPTIONS = 0x20 | 0x40 | 0x200 | 0x800
SIGDN_FILESYSPATH = 0x80058000
CANCELLED = 0x800704C7


def _call(obj, index: int, *args) -> int:
    """COM の部品の index 番目の関数を呼ぶ。失敗したら OSError"""
    table = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    kinds = [type(a) if isinstance(a, ctypes._SimpleCData) else ctypes.c_void_p for a in args]
    result = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *kinds)(table[index])(obj, *args) & 0xFFFFFFFF
    if result & 0x80000000:
        raise OSError(result, 'フォルダを選ぶ窓を使えませんでした')
    return result


def _release(obj) -> None:
    if obj:
        _call(obj, 2)


def _guid(text: str):
    return ctypes.create_string_buffer(uuid.UUID(text).bytes_le, 16)


def ask_folders(title: str, owner: int = 0) -> list[str]:
    """選んだフォルダ。やめたら空。窓を使えなければ OSError"""
    ole32 = ctypes.OleDLL('ole32')
    ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    ole32.CoTaskMemFree.restype = None
    ole32.CoInitializeEx(None, 2)
    dialog, items = ctypes.c_void_p(), ctypes.c_void_p()
    try:
        ole32.CoCreateInstance(_guid(CLSID_FILE_OPEN_DIALOG), None, 1, _guid(IID_FILE_OPEN_DIALOG), ctypes.byref(dialog))
        _call(dialog, 9, ctypes.c_ulong(OPTIONS))  # SetOptions
        _call(dialog, 17, ctypes.c_wchar_p(title))  # SetTitle
        try:
            _call(dialog, 3, ctypes.c_void_p(owner))  # Show
        except OSError as e:
            if e.errno == CANCELLED:
                return []
            raise
        _call(dialog, 27, ctypes.byref(items))  # GetResults
        count = ctypes.c_ulong()
        _call(items, 7, ctypes.byref(count))  # GetCount
        folders = []
        for i in range(count.value):
            item, path = ctypes.c_void_p(), ctypes.c_void_p()
            _call(items, 8, ctypes.c_ulong(i), ctypes.byref(item))  # GetItemAt
            try:
                _call(item, 5, ctypes.c_ulong(SIGDN_FILESYSPATH), ctypes.byref(path))  # GetDisplayName
                folders.append(ctypes.wstring_at(path.value))
            finally:
                ole32.CoTaskMemFree(path)
                _release(item)
        return folders
    finally:
        _release(items)
        _release(dialog)
        ole32.CoUninitialize()
