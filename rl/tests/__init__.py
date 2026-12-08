import os

# The unit tests save, rename and delete brains in temporary folders: they never touch the real external backup vault
# (~/.mc-rl-bot-backups/). A test that checks the vault names its own folder in MCRL_VAULT.
os.environ.setdefault("MCRL_VAULT", "off")
# No always-on-top Screen Control HUD window from a test run (rl/overlay.py; a test that checks it uses its own stub Tk).
os.environ.setdefault("MCRL_OVERLAY", "off")
