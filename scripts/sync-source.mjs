import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// bundle identifier -> upstream repository that publishes the IPA.
// LiveContainer's standalone and +SideStore builds share bundle ID, version
// and build number, so they cannot live in one source (AltStore rejects
// duplicate versions and verifies build numbers against the IPA). Like
// upstream, each build gets its own source file: source.json carries the
// standalone build, source-ss.json the +SideStore build.
const repositories = {
  "com.linkpass.kazumi": { repo: "LinkPass888/Kazumi-Swift" },
  "com.carcanvas.wq": { repo: "LinkPass888/CarCanvas" },
  "com.linkpass888.airbeep": { repo: "LinkPass888/AirBeep" },
  "me.ssus.placard": {
    repo: "LinkPass888/placard",
    // Keep the software version range, drop the exploit ranges in parens.
    strip: [/（hotd0g[^）]*）/g, / \(hotd0g[^)]*\)/g],
  },
  "wiki.qaq.fila": { repo: "LinkPass888/Fila" },
  "com.linkpass.ppsign": { repo: "LinkPass888/PPSign" },
  "com.kdt.livecontainer": {
    repo: "LinkPass888/LiveContainer",
    assetsBySource: {
      "source.json": { name: "LiveContainer.ipa", label: "独立版" },
      "source-ss.json": {
        name: "LiveContainer+SideStore.ipa",
        label: "+SideStore 整合版",
      },
    },
  },
};

const sourceFiles = ["source.json", "source-ss.json"];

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
  const description = (body ?? "")
    .replace(/<img\b[^>]*>\s*/gi, "")
    // Descriptions never mention the IPA being unsigned.
    .replace(/，未签名/g, "")
    .replace(/。未签名。/g, "。")
    .replace(/未签名。/g, "")
    .replace(/未签名/g, "")
    .trim();
  return description || "该版本未提供描述。";
}

let anyChanged = false;

for (const sourceFile of sourceFiles) {
  const sourcePath = path.join(root, sourceFile);
  const source = JSON.parse(await readFile(sourcePath, "utf8"));
  let changed = false;

  for (const app of source.apps) {
    const config = repositories[app.bundleIdentifier];
    if (!config) continue;
    const repository = config.repo;

    const releases = await github(`/repos/${repository}/releases?per_page=20`);
    const release = releaseWithIpa(releases);
    if (!release) {
      // The releases API occasionally returns a list without the IPA; keep
      // the published version rather than failing the whole deploy.
      console.warn(
        `${app.name}: no stable IPA release found for ${repository}, keeping current entry`,
      );
      continue;
    }

    const version = versionFromTag(release.tag_name);
    const current = app.versions?.[0];
    let body = localizedDescriptionFromBody(release.body);
    for (const pattern of config.strip ?? []) body = body.replace(pattern, "");
    // LiveContainer's IPA version is the internal one (3.8.15); the fork
    // release tag (1.0.2) is only the marketing version AltStore displays.
    const internal = body.match(/内部版本号为\s*([0-9.]+)/)?.[1];
    const spec = config.assetsBySource?.[sourceFile];
    const asset = spec
      ? release.assets.find((entry) => entry.name === spec.name)
      : release.assets.find((entry) => /\.ipa$/i.test(entry.name));
    if (!asset) continue;

    // A same-version entry's minOSVersion wins over the head entry's, so a
    // manually corrected value survives re-syncs (e.g. after a withdrawn
    // release is re-published while an older version still heads the list).
    const sameVersion = app.versions?.find(
      (entry) => entry.version === (internal ?? version),
    );
    const digest = asset.digest?.replace(/^sha256:/i, "");
    const label = spec
      ? spec.label + (internal ? ` · 内部版本 ${internal}` : "") + "。"
      : "";
    const nextVersion = {
      version: internal ?? version,
      ...(internal ? { marketingVersion: version } : {}),
      date: release.published_at ?? release.created_at,
      downloadURL: asset.browser_download_url,
      size: asset.size,
      ...(digest ? { sha256: digest } : {}),
      minOSVersion: sameVersion?.minOSVersion ?? current?.minOSVersion,
      localizedDescription: spec
        ? label +
          body.replace(
            /提供独立版与 \+SideStore 整合版。软件内部版本号为 [0-9.]+。/,
            "",
          )
        : body,
    };
    if (!nextVersion.minOSVersion) delete nextVersion.minOSVersion;

    const isCurrent = (app.versions ?? []).some(
      (entry) =>
        entry.version === nextVersion.version &&
        (entry.marketingVersion ?? undefined) ===
          nextVersion.marketingVersion &&
        entry.downloadURL === nextVersion.downloadURL &&
        entry.size === nextVersion.size &&
        (!nextVersion.sha256 || entry.sha256 === nextVersion.sha256) &&
        entry.localizedDescription === nextVersion.localizedDescription,
    );
    if (isCurrent) {
      console.log(`${sourceFile} ${app.name}: ${version} is already current`);
      continue;
    }

    app.versions = [
      nextVersion,
      ...(app.versions ?? []).filter(
        (entry) =>
          entry.version !== nextVersion.version ||
          entry.downloadURL !== nextVersion.downloadURL,
      ),
    ];

    changed = true;
    console.log(`${sourceFile} ${app.name}: updated to ${version}`);
  }

  if (changed) {
    await writeFile(sourcePath, `${JSON.stringify(source, null, 2)}\n`);
    anyChanged = true;
  }
}

if (!anyChanged) {
  console.log("LinkPass Source is up to date");
}
