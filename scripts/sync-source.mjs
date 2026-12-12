import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(root, "source.json");

// bundle identifier -> upstream repository that publishes the unsigned IPA
const repositories = {
  "com.linkpass.kazumi": "LinkPass888/Kazumi-Swift",
  "com.carcanvas.wq": "LinkPass888/CarCanvas",
  "com.linkpass888.airbeep": "LinkPass888/AirBeep",
};

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "linkpass-sideload-source-sync",
  "X-GitHub-Api-Version": "2022-11-28",
};

if (process.env.GITHUB_TOKEN) {
  headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
}

async function github(pathname) {
  const response = await fetch(`https://api.github.com${pathname}`, { headers });

  if (!response.ok) {
    throw new Error(`GitHub API ${response.status}: ${pathname}`);
  }

  return response.json();
}

function releaseWithIpa(releases) {
  return releases.find((release) => {
    if (release.draft || release.prerelease) return false;
    return release.assets?.some((asset) => /\.ipa$/i.test(asset.name));
  });
}

function versionFromTag(tag) {
  return tag.replace(/^v/i, "");
}

function localizedDescriptionFromBody(body) {
  const description = (body ?? "").replace(/<img\b[^>]*>\s*/gi, "").trim();
  return description || "该版本未提供描述。";
}

const source = JSON.parse(await readFile(sourcePath, "utf8"));
let changed = false;

for (const app of source.apps) {
  const repository = repositories[app.bundleIdentifier];
  if (!repository) continue;

  const releases = await github(`/repos/${repository}/releases?per_page=20`);
  const release = releaseWithIpa(releases);
  if (!release) {
    // The releases API occasionally returns a list without the IPA; keep the
    // published version rather than failing the whole deploy.
    console.warn(`${app.name}: no stable IPA release found for ${repository}, keeping current entry`);
    continue;
  }

  const ipa = release.assets.find((asset) => /\.ipa$/i.test(asset.name));
  const version = versionFromTag(release.tag_name);
  const current = app.versions?.[0];
  const digest = ipa.digest?.replace(/^sha256:/i, "");
  const localizedDescription = localizedDescriptionFromBody(release.body);
  const isCurrent =
    current?.version === version &&
    current?.downloadURL === ipa.browser_download_url &&
    (!digest || current?.sha256 === digest) &&
    current?.localizedDescription === localizedDescription;

  if (isCurrent) {
    console.log(`${app.name}: ${version} is already current`);
    continue;
  }

  // A same-version entry's minOSVersion wins over the head entry's, so a
  // manually corrected value survives re-syncs (e.g. after a withdrawn
  // release is re-published while an older version still heads the list).
  const sameVersion = app.versions?.find((entry) => entry.version === version);

  const nextVersion = {
    version,
    date: release.published_at ?? release.created_at,
    downloadURL: ipa.browser_download_url,
    size: ipa.size,
    ...(digest ? { sha256: digest } : {}),
    minOSVersion: sameVersion?.minOSVersion ?? current?.minOSVersion,
    localizedDescription,
  };

  if (!nextVersion.minOSVersion) delete nextVersion.minOSVersion;

  app.versions = [
    nextVersion,
    ...(app.versions ?? []).filter(
      (entry) =>
        entry.version !== nextVersion.version ||
        entry.downloadURL !== nextVersion.downloadURL,
    ),
  ];

  changed = true;
  console.log(`${app.name}: updated to ${version}`);
}

if (changed) {
  await writeFile(sourcePath, `${JSON.stringify(source, null, 2)}\n`);
} else {
  console.log("LinkPass Source is up to date");
}