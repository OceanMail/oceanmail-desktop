/*
 * OceanMail Desktop launcher (Windows).
 *
 * Starts OceanMail's own bundled, pinned Thunderbird copy
 * (<install dir>\thunderbird\thunderbird.exe) against an OceanMail-only
 * profile in %LOCALAPPDATA%\OceanMail\Desktop\Profile. It never uses a
 * stock Thunderbird installation or its profiles (Decision 0005).
 *
 * On every start it copies oceanmail-user.js into the profile as user.js
 * and writes extension proxy files pointing at <install dir>\extension and
 * <install dir>\theme,
 * exactly like desktop/packaging/linux/oceanmail-desktop.
 *
 * It passes -override <install dir>\oceanmail-app.ini, which moves Gecko's
 * own app-data folder (crash-report and ping markers) from
 * %APPDATA%\Thunderbird to %APPDATA%\OceanMail\Desktop (desktop #126). A
 * missing file stops the start rather than letting those markers land in
 * stock Thunderbird's folder.
 *
 * Build: x86_64-w64-mingw32-gcc -municode -mwindows -O2 launcher.c res.o
 *        -lshell32 -lole32 -luuid -o OceanMail.exe
 *
 * SPDX-License-Identifier: AGPL-3.0-only
 */
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <shlobj.h>
#include <knownfolders.h>
#include <stdarg.h>
#include <stdio.h>
#include <wchar.h>

#define BUF 32768
/* CreateProcessW's limit for a command line, terminating NUL included. */
#define CMDLINE_MAX 32767
#define EXTENSION_ID L"oceanmail@oceanmail.dev"
#define THEME_ID L"oceanmail-theme@oceanmail.dev"

static wchar_t app_dir[BUF], profile[BUF], path[BUF], target[BUF], override_ini[BUF], cmdline[BUF];

static int write_utf8(const wchar_t *file, const wchar_t *text)
{
    static char utf8[BUF * 3];
    int len = WideCharToMultiByte(CP_UTF8, 0, text, -1, utf8, sizeof utf8, NULL, NULL);
    if (len <= 0) return 0;
    HANDLE h = CreateFileW(file, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) return 0;
    DWORD written;
    BOOL ok = WriteFile(h, utf8, (DWORD)(len - 1), &written, NULL);
    CloseHandle(h);
    return ok;
}

/* Formats into out[size]. Returns 0, and leaves out empty, when the text does
 * not fit with its terminating NUL, so no cut-off path or command is used. */
static int format(wchar_t *out, size_t size, const wchar_t *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    int n = vswprintf(out, size, fmt, ap);
    va_end(ap);
    if (n < 0 || (size_t)n >= size) {
        out[0] = L'\0';
        return 0;
    }
    return 1;
}

static int fail(const wchar_t *what)
{
    wchar_t msg[1024]; /* every `what` is a short literal */
    swprintf(msg, 1024, L"OceanMail Desktop could not start.\n\n%ls\n(error %lu)", what, GetLastError());
    MessageBoxW(NULL, msg, L"OceanMail Desktop", MB_ICONERROR | MB_OK);
    return 1;
}

static int too_long(const wchar_t *what)
{
    SetLastError(ERROR_FILENAME_EXCED_RANGE);
    return fail(what);
}

#define PATH_TOO_LONG L"The OceanMail Desktop folder or profile path is too long."

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR args, int show)
{
    (void)inst; (void)prev; (void)show;

    DWORD n = GetModuleFileNameW(NULL, app_dir, BUF);
    if (n == 0 || n >= BUF) return fail(L"Cannot find the launcher's own location.");
    wchar_t *slash = wcsrchr(app_dir, L'\\');
    if (!slash) return fail(L"Unexpected launcher path.");
    *slash = L'\0';

    if (!format(override_ini, BUF, L"%ls\\oceanmail-app.ini", app_dir)) return too_long(PATH_TOO_LONG);
    DWORD attrs = GetFileAttributesW(override_ini);
    if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_DIRECTORY))
        return fail(L"oceanmail-app.ini is missing from the OceanMail Desktop folder. Reinstall OceanMail Desktop.");

    DWORD env = GetEnvironmentVariableW(L"OCEANMAIL_PROFILE", profile, BUF);
    if (env == 0 || env >= BUF) {
        PWSTR local = NULL;
        if (FAILED(SHGetKnownFolderPath(&FOLDERID_LocalAppData, 0, NULL, &local)))
            return fail(L"Cannot find the local application data folder.");
        int ok = format(profile, BUF, L"%ls\\OceanMail\\Desktop\\Profile", local);
        CoTaskMemFree(local);
        if (!ok) return too_long(PATH_TOO_LONG);
    }

    if (!format(path, BUF, L"%ls\\extensions", profile)) return too_long(PATH_TOO_LONG);
    int rc = SHCreateDirectoryExW(NULL, path, NULL);
    if (rc != ERROR_SUCCESS && rc != ERROR_ALREADY_EXISTS && rc != ERROR_FILE_EXISTS)
        return fail(L"Cannot create the OceanMail profile folder.");

    if (!format(path, BUF, L"%ls\\oceanmail-user.js", app_dir)) return too_long(PATH_TOO_LONG);
    if (!format(target, BUF, L"%ls\\user.js", profile)) return too_long(PATH_TOO_LONG);
    if (!CopyFileW(path, target, FALSE))
        return fail(L"Cannot write OceanMail preferences into the profile.");

    /* Extension proxy files: one line each, the directory to load, UTF-8. */
    if (!format(path, BUF, L"%ls\\extension", app_dir)) return too_long(PATH_TOO_LONG);
    if (!format(target, BUF, L"%ls\\extensions\\" EXTENSION_ID, profile)) return too_long(PATH_TOO_LONG);
    if (!write_utf8(target, path)) return fail(L"Cannot register the OceanMail extension.");
    if (!format(path, BUF, L"%ls\\theme", app_dir)) return too_long(PATH_TOO_LONG);
    if (!format(target, BUF, L"%ls\\extensions\\" THEME_ID, profile)) return too_long(PATH_TOO_LONG);
    if (!write_utf8(target, path)) return fail(L"Cannot register the OceanMail theme.");

    /* Crash reports from an OceanMail build must not go to Mozilla. */
    SetEnvironmentVariableW(L"MOZ_CRASHREPORTER_DISABLE", L"1");

    /* app_dir is the module path as Windows reports it. If OceanMail.exe was
     * started through an 8.3 short path, thunderbird.exe gets the same short
     * path here, and Gecko's TaskBarIDs lookup name (from its own module path)
     * may then not match the long name the installer wrote, so the window
     * falls back to Thunderbird's taskbar identity (a /D= install concern;
     * the installer's shortcuts point at the long path). Not normalised here. */
    if (!format(path, BUF, L"%ls\\thunderbird\\thunderbird.exe", app_dir)) return too_long(PATH_TOO_LONG);
    if (!format(cmdline, CMDLINE_MAX, L"\"%ls\" -override \"%ls\" -no-remote -profile \"%ls\" %ls",
                path, override_ini, profile, args ? args : L""))
        return too_long(L"The command given to OceanMail Desktop is too long (for example a very long mailto: link).");

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof si);
    si.cb = sizeof si;
    ZeroMemory(&pi, sizeof pi);
    if (!CreateProcessW(path, cmdline, NULL, NULL, FALSE, 0, NULL, app_dir, &si, &pi))
        return fail(L"Cannot start OceanMail's bundled Thunderbird.");
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 0;
}
