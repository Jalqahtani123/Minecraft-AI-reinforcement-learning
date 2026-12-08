"""Compute Hardware Selector: pick the device the neural network runs on, safely.

config/settings.json:
    "compute_device": "auto" | "cpu" | "xpu" | "cuda" | "other"
    "custom_device":  "" or a torch device string for "other", e.g. "mps", "cuda:1", "xpu:0", "privateuseone:0"

    auto   NVIDIA CUDA (or AMD ROCm) -> Intel Arc XPU -> Apple MPS -> DirectML (torch_directml) -> CPU
    cpu    always the CPU
    xpu    Integrated Graphics (Intel Arc / iGPU): torch.xpu, or DirectML on Windows if torch_directml is installed
    cuda   NVIDIA GPU (CUDA)
    other  custom_device if given, else Apple MPS -> AMD ROCm -> DirectML

Nothing here ever crashes: an unavailable choice falls back to the CPU with a plain-English warning. Everything runs
in torch.float32. The dashboard can switch the device while training runs (move_model, between rollouts).

Run `python -m rl.device` to see what this PC would use (`--json`: one line for `npm run doctor`).
"""
from __future__ import annotations

import re
import sys
from dataclasses import dataclass

PREFERENCES = ("auto", "cpu", "xpu", "cuda", "other")
PREFERENCE_LABELS = {
    "auto": "Auto (Fastest Available)",
    "cpu": "CPU (Any PC)",
    "xpu": "Integrated Graphics (Intel Arc / iGPU)",
    "cuda": "NVIDIA GPU (CUDA)",
    "other": "Other GPU (AMD / Apple / Custom)",
}
ALIASES = {
    "": "auto", "fastest": "auto", "gpu": "auto",
    "intel": "xpu", "arc": "xpu", "igpu": "xpu", "integrated": "xpu",
    "nvidia": "cuda", "gpu_cuda": "cuda",
    "custom": "other", "amd": "other", "rocm": "other", "apple": "other", "mps": "other", "directml": "other",
}
CUSTOM_RE = re.compile(r"^(cpu|cuda|xpu|mps|privateuseone|dml)(:\d{1,2})?$")
CPU_FALLBACK = " Using the CPU instead - slower, but everything still works."
_MISSING = object()


@dataclass(frozen=True)
class ResolvedDevice:
    device: str  # "cpu", "cuda", "cuda:1", "xpu", "mps", "privateuseone:0"
    name: str  # adapter name, e.g. "Intel(R) Arc(TM) 140V GPU"
    preference: str = "auto"
    custom: str = ""
    warning: str | None = None

    @property
    def label(self) -> str:
        return "CPU" if self.device == "cpu" else f"{self.name} ({self.device})"

    def hud(self) -> dict:
        """Fields the dashboard shows: badge, "Active: ..." line and the fallback banner."""
        return {"gpu": self.label, "gpu_device": self.device, "gpu_warning": self.warning,
                "compute_device": self.preference, "custom_device": self.custom}


def normalize_preference(preference) -> str:
    p = str(preference or "").strip().lower()
    p = ALIASES.get(p, p)
    return p if p in PREFERENCES else "auto"


def valid_custom(custom: str) -> bool:
    return bool(CUSTOM_RE.match(str(custom or "").strip().lower()))


# ---- probes (each one is wrapped: a broken driver means "not available", never a crash) ----------------
def _index(dev: str) -> int:
    return int(dev.split(":", 1)[1]) if ":" in dev else 0


def _safe(fn, default=False):
    try:
        return fn()
    except Exception:
        return default


def _cuda_ok(torch, index=0) -> bool:
    c = getattr(torch, "cuda", None)
    return bool(c is not None and _safe(c.is_available) and index < _safe(c.device_count, 0))


def _xpu_ok(torch, index=0) -> bool:
    x = getattr(torch, "xpu", None)
    return bool(x is not None and _safe(x.is_available) and index < _safe(x.device_count, 1))


def _mps_ok(torch) -> bool:
    m = getattr(getattr(torch, "backends", None), "mps", None)
    return bool(m is not None and _safe(m.is_available))


def _dml_ok(dml, index=0) -> bool:
    return bool(dml is not None and _safe(dml.is_available, True) and index < _safe(dml.device_count, 1))


def _is_rocm(torch) -> bool:
    return bool(getattr(getattr(torch, "version", None), "hip", None))


def _probe(torch, dev: str) -> bool:
    """Final check: can a tensor really be created there?"""
    zeros = getattr(torch, "zeros", None)
    if zeros is None:
        return True
    return bool(_safe(lambda: zeros(1, device=dev) is not None))


def _name(torch, dml, dev: str) -> str:
    kind, idx = dev.split(":", 1)[0], _index(dev)
    if kind == "cpu":
        return "CPU"
    if kind == "cuda":
        name = _safe(lambda: torch.cuda.get_device_name(idx), "") or "GPU"
        return f"{name} [ROCm]" if _is_rocm(torch) else name
    if kind == "xpu":
        return _safe(lambda: torch.xpu.get_device_name(idx), "") or "Intel Arc iGPU"
    if kind == "mps":
        return "Apple GPU (Metal)"
    if kind == "privateuseone":
        return (_safe(lambda: dml.device_name(idx), "") or "GPU") + " [DirectML]"
    return dev


def _load_torch():
    import torch

    return torch


def _load_directml():
    try:
        import torch_directml  # optional: Windows DirectML for AMD / Intel / any DX12 GPU

        return torch_directml
    except Exception:
        return None


def resolve_device(preference: str, custom_str: str = "", torch_mod=None, directml=_MISSING,
                   platform: str | None = None) -> ResolvedDevice:
    """Turn a dashboard choice into a usable device. Unavailable choices fall back to "cpu" with a warning."""
    pref = normalize_preference(preference)
    custom = str(custom_str or "").strip().lower()
    torch = torch_mod if torch_mod is not None else _load_torch()
    dml = _load_directml() if directml is _MISSING else directml
    windows = (platform or sys.platform).startswith("win")

    def use(dev: str, warning: str | None = None) -> ResolvedDevice:
        return ResolvedDevice(dev, _name(torch, dml, dev), pref, custom, warning)

    def fallback(msg: str) -> ResolvedDevice:
        return ResolvedDevice("cpu", "CPU", pref, custom, msg + CPU_FALLBACK)

    raw = str(preference or "").strip().lower()
    note = None if raw in PREFERENCES or raw in ALIASES else f"Unknown compute_device '{preference}' - using Auto."

    if pref == "cpu":
        return use("cpu")

    if pref == "auto":
        if _cuda_ok(torch) and _probe(torch, "cuda"):
            return use("cuda", note)
        if _xpu_ok(torch) and _probe(torch, "xpu"):
            return use("xpu", note)
        if _mps_ok(torch) and _probe(torch, "mps"):
            return use("mps", note)
        if _dml_ok(dml):
            return use("privateuseone:0", note)
        return use("cpu", note)

    if pref == "xpu":
        if _xpu_ok(torch) and _probe(torch, "xpu"):
            return use("xpu")
        if windows and _dml_ok(dml):
            return use("privateuseone:0")
        return fallback("Integrated Graphics (Intel Arc XPU) is not available on this PC. Update the Intel graphics "
                        "driver and run UPDATE_REPAIR.bat (Update & Repair) so it installs the XPU build of PyTorch.")

    if pref == "cuda":
        if _cuda_ok(torch) and _probe(torch, "cuda"):
            return use("cuda")
        return fallback("No NVIDIA GPU (CUDA) was found. Install the NVIDIA driver and run UPDATE_REPAIR.bat (Update & Repair) "
                        "so it installs the CUDA build of PyTorch.")

    # pref == "other"
    if custom:
        if not valid_custom(custom):
            return fallback(f"'{custom}' is not a device name. Use something like mps, cuda:1, xpu:0 or privateuseone:0.")
        kind, idx = custom.split(":", 1)[0], _index(custom)
        if kind == "dml":
            custom_dev, ok = f"privateuseone:{idx}", _dml_ok(dml, idx)
        elif kind == "privateuseone":
            custom_dev, ok = custom, _dml_ok(dml, idx)
        elif kind == "cuda":
            custom_dev, ok = custom, _cuda_ok(torch, idx)
        elif kind == "xpu":
            custom_dev, ok = custom, _xpu_ok(torch, idx)
        elif kind == "mps":
            custom_dev, ok = "mps", _mps_ok(torch)
        else:
            custom_dev, ok = "cpu", True
        if ok and _probe(torch, custom_dev):
            return use(custom_dev)
        return fallback(f"The custom device '{custom}' is not available on this PC.")
    if _mps_ok(torch) and _probe(torch, "mps"):
        return use("mps")
    if _cuda_ok(torch) and _probe(torch, "cuda"):
        return use("cuda")  # AMD ROCm builds of PyTorch also use the "cuda" device name
    if _dml_ok(dml):
        return use("privateuseone:0")
    return fallback("No other GPU (Apple MPS, AMD ROCm or DirectML) was found.")


# ---- the active device of this process --------------------------------------------------------------------
CURRENT: ResolvedDevice | None = None


def probe(torch_mod=None, directml=_MISSING) -> dict:
    """What this PC's PyTorch build can run on (npm run doctor): never raises; torch missing -> {"torch": None, ...}."""
    out = {"torch": None, "cuda": False, "cuda_name": "", "rocm": False, "xpu": False, "xpu_name": "", "mps": False,
           "directml": False, "best": "cpu", "cpu_threads": 0}
    try:
        torch = torch_mod if torch_mod is not None else _load_torch()
    except Exception as exc:
        out["error"] = f"PyTorch is not installed: {exc}"[:200]
        return out
    dml = _load_directml() if directml is _MISSING else directml
    out["torch"] = str(getattr(torch, "__version__", "?"))
    out["cpu_threads"] = int(_safe(lambda: torch.get_num_threads(), 0) or 0)
    if _cuda_ok(torch):
        out.update(cuda=True, cuda_name=_name(torch, dml, "cuda:0"), rocm=_is_rocm(torch))
    if _xpu_ok(torch):
        out.update(xpu=True, xpu_name=_name(torch, dml, "xpu:0"))
    out["mps"] = _mps_ok(torch)
    out["directml"] = _dml_ok(dml) if dml is not None else False
    out["best"] = "cuda" if out["cuda"] else "xpu" if out["xpu"] else "mps" if out["mps"] else \
        "privateuseone" if out["directml"] else "cpu"
    return out


def announce(r: ResolvedDevice) -> None:
    print(f"Active Compute Device: {r.label}  [Compute Hardware: {PREFERENCE_LABELS[r.preference]}]")
    if r.warning:
        print(f"WARNING: {r.warning}")


def select_device(preference: str, custom: str = "", quiet: bool = False, **kw) -> ResolvedDevice:
    """Resolve, remember as the active device and print it (unless quiet)."""
    global CURRENT
    r = resolve_device(preference, custom, **kw)
    CURRENT = r
    if not quiet:
        announce(r)
    return r


MATMUL_PRECISIONS = ("highest", "high", "medium")
DEFAULT_CPU_THREADS = 4


def runtime_options(settings: dict | None) -> tuple[int, str]:
    """(threads, matmul precision) from config/settings.json rl.cpu_threads (default 4, 1 .. this PC's cores) and
    rl.matmul_precision (highest | high | medium, default high)."""
    import os

    rl = (settings or {}).get("rl") or {}
    try:
        threads = int(rl.get("cpu_threads", DEFAULT_CPU_THREADS))
    except (TypeError, ValueError):
        threads = DEFAULT_CPU_THREADS
    threads = max(1, min(threads if threads > 0 else DEFAULT_CPU_THREADS, os.cpu_count() or 1))
    prec = str(rl.get("matmul_precision", "high")).lower()
    return threads, prec if prec in MATMUL_PRECISIONS else "high"


def apply_runtime(settings: dict | None = None, torch_mod=None) -> dict:
    """PyTorch CPU threads and float32 matmul precision ("high" lets CUDA / XPU use TF32 / bf16-accumulate kernels; the
    weights stay float32). Never raises; returns what was applied."""
    threads, prec = runtime_options(settings)
    out = {"cpu_threads": None, "matmul_precision": None}
    try:
        torch = torch_mod if torch_mod is not None else _load_torch()
    except Exception:
        return out
    try:
        torch.set_num_threads(threads)
        out["cpu_threads"] = threads
    except Exception:
        pass
    setter = getattr(torch, "set_float32_matmul_precision", None)
    if setter is not None:
        try:
            setter(prec)
            out["matmul_precision"] = prec
        except Exception:
            pass
    return out


def get_device(settings: dict | None = None) -> str:
    """Device string from config/settings.json compute_device / custom_device (float32, never crashes). Also applies
    rl.cpu_threads / rl.matmul_precision (apply_runtime)."""
    import torch

    if settings is None:
        from rl.config import load_settings

        settings = load_settings()
    torch.set_default_dtype(torch.float32)
    apply_runtime(settings, torch)
    return select_device(settings.get("compute_device", "auto"), settings.get("custom_device", "")).device


def active_device(default: str) -> str:
    return CURRENT.device if CURRENT is not None else default


def device_label(device: str) -> str:
    if CURRENT is not None and CURRENT.device == str(device):
        return CURRENT.label
    return "CPU" if str(device) == "cpu" else ("Intel Arc iGPU (xpu)" if str(device) == "xpu" else str(device))


def memory_info(device: str) -> dict:
    """Dashboard telemetry: dtype and accelerator memory in MB (None when the backend does not report it)."""
    out = {"dtype": "float32", "vram_used_mb": None, "vram_total_mb": None}
    try:
        import torch

        kind = str(device).split(":")[0]
        if kind == "cuda" and torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info(torch.device(device))
            out.update(vram_used_mb=round((total - free) / 1048576), vram_total_mb=round(total / 1048576))
        elif kind == "xpu" and hasattr(torch, "xpu") and torch.xpu.is_available():
            props = torch.xpu.get_device_properties(torch.device(device))
            out.update(vram_used_mb=round(torch.xpu.memory_allocated(torch.device(device)) / 1048576),
                       vram_total_mb=round(props.total_memory / 1048576))
    except Exception:  # telemetry must never break training
        pass
    return out


def hud_info(device: str) -> dict:
    if CURRENT is not None and CURRENT.device == str(device):
        return CURRENT.hud()
    return {"gpu": device_label(device), "gpu_device": str(device), "gpu_warning": None}


def move_model(model, device: str) -> None:
    """Live switch: move an SB3 model (policy, optimizer state, rollout buffer) to another device."""
    import torch

    dev = torch.device(device)
    model.policy.to(dev)
    model.device = dev
    opt = getattr(model.policy, "optimizer", None)
    if opt is not None:
        for state in opt.state.values():
            for k, v in list(state.items()):
                if k != "step" and torch.is_tensor(v):  # Adam keeps "step" on the CPU
                    state[k] = v.to(dev)
    buf = getattr(model, "rollout_buffer", None)
    if buf is not None:
        buf.device = dev


if __name__ == "__main__":
    if "--json" in sys.argv[1:]:  # npm run doctor: one JSON line, nothing else
        import json

        print(json.dumps(probe()))
        raise SystemExit(0)
    from rl.config import load_settings

    s = load_settings()
    try:
        import torch

        print("torch", torch.__version__)
    except Exception as exc:  # setup check: torch missing is a real problem
        raise SystemExit(f"PyTorch is not installed: {exc}")
    for pref in PREFERENCES[:4]:
        r = resolve_device(pref)
        print(f"  {PREFERENCE_LABELS[pref]:<42} -> {r.label}{'  (fallback)' if r.warning else ''}")
    select_device(s.get("compute_device", "auto"), s.get("custom_device", ""))
