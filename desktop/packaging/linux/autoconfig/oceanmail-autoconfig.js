// OceanMail Desktop (desktop #335): run thunderbird/oceanmail.cfg at startup.
// Installed as thunderbird/defaults/pref/oceanmail-autoconfig.js, a new file
// beside Mozilla's own; no Mozilla file is changed (ADR-018). Linux only.
pref("general.config.filename", "oceanmail.cfg");
pref("general.config.obscure_value", 0);
// The .cfg needs js-ctypes, which the AutoConfig sandbox does not offer.
pref("general.config.sandbox_enabled", false);
