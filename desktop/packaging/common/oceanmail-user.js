// OceanMail Desktop profile preferences.
//
// Copied into the OceanMail profile as user.js by the packaged launcher on
// every start (desktop/packaging/linux/oceanmail-desktop,
// desktop/packaging/windows/launcher.c). Profile-scoped only: it never
// touches a separately installed stock Thunderbird or its profiles
// (Decision 0005). The first five match desktop/scripts/dev-launch.sh and
// were confirmed against the pinned 140.14.0esr build (see
// docs/THUNDERBIRD_BASELINE.md).
user_pref("mail.accounthub.enabled", false);
user_pref("mail.provider.suppress_dialog_on_startup", true);
user_pref("mail.chat.enabled", false);
// Loads the unsigned, OceanMail-shipped extension through the profile's
// extension proxy file.
user_pref("xpinstall.signatures.required", false);
user_pref("extensions.autoDisableScopes", 0);
// Packaging additions. OceanMail must not ask to become the system default
// mail client (Decision 0005: no protocol-handler/registration changes that
// would affect stock Thunderbird), must not open a web start page at
// launch (boats are usually offline), and must not report usage data to
// Mozilla on behalf of an OceanMail build.
user_pref("mail.shell.checkDefaultClient", false);
user_pref("mailnews.start_page.enabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("datareporting.healthreport.uploadEnabled", false);
user_pref("toolkit.telemetry.enabled", false);
// Thunderbird's in-app notifications (donation appeals, Thunderbird news)
// are about Thunderbird, not OceanMail Desktop, and need the Internet.
user_pref("mail.inappnotifications.enabled", false);
// The (disabled) start page would otherwise point at thunderbird.net.
user_pref("mailnews.start_page.url", "about:blank");
// DT-14 (UI-57, UI-58): only Emergency interrupts. An ordinary arrival is
// visible but quiet: the unread count, badge and tray icon stay, but
// Thunderbird's new-mail alert pop-up and sound are off. OceanMail raises
// its own system notification for an Emergency notice only.
user_pref("mail.biff.show_alert", false);
user_pref("mail.biff.play_sound", false);
// desktop #25: on macOS, Thunderbird's built-in "Mac OS X Address Book"
// directory (ldap_2.servers.osx, dirType 3) reads the system Contacts and
// makes macOS ask for Contacts access at the first start. OceanMail does not
// use the system address book. Position 0 is how Thunderbird itself marks
// that directory removed, so its address book manager never loads it. Only
// this profile is affected; no Mozilla file changes (ADR-018). On Linux and
// Windows no such directory exists and the pref does nothing.
user_pref("ldap_2.servers.osx.position", 0);
