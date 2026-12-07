import os

# The unit tests save, rename and delete brains in temporary folders: they never touch the real external backup vault
# (~/.mc-rl-bot-backups/). A test that checks the vault names its own folder in MCRL_VAULT.
os.environ.setdefault("MCRL_VAULT", "off")
