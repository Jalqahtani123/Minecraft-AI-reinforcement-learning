"""Intel Arc iGPU (torch.xpu) device selection shared by train.py and play.py."""
from __future__ import annotations

ACTIVE_XPU_LINE = "Active Compute Device: Intel Arc iGPU (xpu)"


def get_device() -> str:
    """Return "xpu" when the Intel Arc iGPU is usable, otherwise warn and return "cpu".

    Everything runs in torch.float32 (no mixed precision, so no loss scaling is involved).
    """
    import torch

    torch.set_default_dtype(torch.float32)
    xpu = getattr(torch, "xpu", None)
    if xpu is not None and xpu.is_available():
        print(ACTIVE_XPU_LINE)
        try:
            print(f"  XPU adapter: {xpu.get_device_name(0)}")
        except Exception:  # name lookup is cosmetic only
            pass
        return "xpu"
    print("WARNING: torch.xpu.is_available() is False - update the Intel Arc graphics driver and")
    print("         re-run scripts/setup to get the XPU build of PyTorch. Falling back to CPU.")
    print("Active Compute Device: CPU (fallback)")
    return "cpu"


def device_label(device: str) -> str:
    return "Intel Arc iGPU (xpu)" if device == "xpu" else "CPU"
