// Windows taskbar identity (#126 part 2): the NSIS installer gives our
// Thunderbird copy the AppUserModelID OceanMail.Desktop through Gecko's
// per-user TaskBarIDs value, keyed by our install path only, and puts the
// same ID on the OceanMail shortcuts. These checks read installer.nsi; only
// the Windows package CI run (desktop-packages.yml) proves the result.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const nsi = await readFile(new URL("./installer.nsi", import.meta.url), "utf8");
const lines = nsi.split(/\r?\n/).map((l) => l.trim());

function section(name) {
  const start = lines.findIndex((l) => l.startsWith(`Section "${name}"`));
  assert.notEqual(start, -1, `section ${name} missing`);
  const end = lines.indexOf("SectionEnd", start);
  return lines.slice(start, end);
}

test("the AppUserModelID and Gecko's TaskBarIDs key are defined once", () => {
  assert.ok(lines.includes('!define AUMID "OceanMail.Desktop"'));
  assert.ok(lines.includes('!define TASKBAR_KEY "Software\\Mozilla\\Thunderbird\\TaskBarIDs"'));
});

test("install writes the TaskBarIDs value for our thunderbird folder only, per user", () => {
  const writes = lines.filter((l) => l.includes("${TASKBAR_KEY}") && l.startsWith("WriteReg"));
  assert.deepEqual(writes, ['WriteRegStr HKCU "${TASKBAR_KEY}" "$INSTDIR\\thunderbird" "${AUMID}"']);
  assert.ok(section("OceanMail Desktop").includes(writes[0]));
  assert.ok(!/HKLM/.test(nsi), "no machine-wide registry writes");
});

test("both shortcuts get the AppUserModelID right after they are created", () => {
  for (const [name, lnk] of [
    ["OceanMail Desktop", "$SMPROGRAMS\\${APPNAME}.lnk"],
    ["Desktop shortcut", "$DESKTOP\\${APPNAME}.lnk"]
  ]) {
    const body = section(name);
    const create = body.findIndex((l) => l.startsWith(`CreateShortCut "${lnk}"`));
    assert.notEqual(create, -1, `${name}: shortcut not created`);
    assert.equal(body[create + 1], `!insertmacro SetShortcutAUMID "${lnk}"`);
  }
});

test("the helper sets PKEY_AppUserModel_ID as VT_LPWSTR and saves the shortcut", () => {
  assert.match(nsi, /\{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3\}", i 5\)/);
  assert.match(nsi, /\*\(i 31, i 0, w "\$\{AUMID\}", p 0\)/);
  assert.match(nsi, /\$3->6\(p r4, p r5\)/, "IPropertyStore::SetValue");
  assert.match(nsi, /\$3->7\(\)/, "IPropertyStore::Commit");
  assert.match(nsi, /\$2->6\(p 0, i 1\)/, "IPersistFile::Save");
});

test("uninstall removes our value and never the whole Mozilla key", () => {
  const body = section("Uninstall");
  assert.ok(body.includes('DeleteRegValue HKCU "${TASKBAR_KEY}" "$INSTDIR\\thunderbird"'));
  const keyDeletes = body.filter((l) => l.startsWith("DeleteRegKey") && /Mozilla|TASKBAR_KEY/.test(l));
  assert.deepEqual(keyDeletes, ['DeleteRegKey /ifnosubkeys /ifnovalues HKCU "${TASKBAR_KEY}"']);
});
