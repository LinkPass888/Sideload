import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(root, "source.json");

// bundle identifier -> upstream repository that publishes the unsigned IPA
// assets: IPA file names to publish as version entries, in order. Most apps
// publish one; LiveContainer publishes a standalone and a +SideStore build
// under the same version, told apart by downloadURL and description label.
const repositories = {
  "com.linkpass.kazumi": { repo: "LinkPass888/Kazumi-Swift" },
  "com.carcanvas.wq": { repo: "LinkPass888/CarCanvas" },
  "com.linkpass888.airbeep": { repo: "LinkPass888/AirBeep" },
  "me.ssus.placard": {
    repo: "LinkPass888/placard",
    // Keep the software version range, drop the exploit ranges in parens.
    strip: [/（hotd0g[^）]*）/g, / \(hotd0g[^)]*\)/g],
  },
  "com.kdt.livecontainer": {
    repo: "LinkPass888/LiveContainer",
    assets: [
      { name: "LiveContainer.ipa", label: "独立版。" },
      { name: "LiveContainer+SideStore.ipa", label: "+SideStore 整合版。" },
    ],
  },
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
  const config = repositories[app.bundleIdentifier];
  if (!config) continue;
  const repository = config.repo;

  const releases = await github(`/repos/${repository}/releases?per_page=20`);
  const release = releaseWithIpa(releases);
  if (!release) {
    // The releases API occasionally returns a list without the IPA; keep the
    // published version rather than failing the whole deploy.
    console.warn(`${app.name}: no stable IPA release found for ${repository}, keeping current entry`);
    continue;
  }

  const version = versionFromTag(release.tag_name);
  const current = app.versions?.[0];
  let body = localizedDescriptionFromBody(release.body);
  for (const pattern of config.strip ?? []) body = body.replace(pattern, "");
  // LiveContainer's IPA version is the internal one (3.8.15); the fork
  // release tag (1.0.2) is only the marketing version AltStore displays.
  const internal = body.match(/内部版本号为\s*([0-9.]+)/)?.[1];
  const wanted = config.assets
    ? config.assets
        .map((spec) => ({
          spec,
          asset: release.assets.find((asset) => asset.name === spec.name),
        }))
        .filter((entry) => entry.asset)
    : [
        {
          spec: {},
          asset: release.assets.find((asset) => /\.ipa$/i.test(asset.name)),
        },
      ];
  if (wanted.length === 0) continue;

  // A same-version entry's minOSVersion wins over the head entry's, so a
  // manually corrected value survives re-syncs (e.g. after a withdrawn
  // release is re-published while an older version still heads the list).
  const sameVersion = app.versions?.find((entry) => entry.version === (internal ?? version));

  const nextVersions = wanted.map(({ spec, asset }) => {
    const digest = asset.digest?.replace(/^sha256:/i, "");
    const entry = {
      version: internal ?? version,
      ...(internal ? { marketingVersion: version } : {}),
      date: release.published_at ?? release.created_at,
      downloadURL: asset.browser_download_url,
      size: asset.size,
      ...(digest ? { sha256: digest } : {}),
      minOSVersion: sameVersion?.minOSVersion ?? current?.minOSVersion,
      ...(spec.label
        ? {
            // AltStore rejects duplicate version strings; buildVersion
            // (buildNumber for LiveContainer's parser) tells the two
            // same-version builds apart.
            buildVersion:
              spec.label.replace("。", "") +
              (body.match(/内部版本号为\s*([0-9.]+)/)
                ? ` · 内部版本 ${body.match(/内部版本号为\s*([0-9.]+)/)[1]}`
                : ""),
            buildNumber:
              spec.label.replace("。", "") +
              (body.match(/内部版本号为\s*([0-9.]+)/)
                ? ` · 内部版本 ${body.match(/内部版本号为\s*([0-9.]+)/)[1]}`
                : ""),
          }
        : {}),
      localizedDescription: spec.label
        ? spec.label.replace("。", "") +
          (body.match(/内部版本号为\s*([0-9.]+)/)
            ? ` · 内部版本 ${body.match(/内部版本号为\s*([0-9.]+)/)[1]}`
            : "") +
          "。" +
          body.replace(/提供独立版与 \+SideStore 整合版，未签名。软件内部版本号为 [0-9.]+。/, "未签名。")
        : body,
    };
    if (!entry.minOSVersion) delete entry.minOSVersion;
    return entry;
  });

  const isCurrent = nextVersions.every((next) =>
    (app.versions ?? []).some(
      (entry) =>
        entry.version === next.version &&
        (entry.marketingVersion ?? undefined) === next.marketingVersion &&
        entry.downloadURL === next.downloadURL &&
        entry.size === next.size &&
        (!next.sha256 || entry.sha256 === next.sha256) &&
        entry.localizedDescription === next.localizedDescription &&
        (entry.buildVersion ?? undefined) === next.buildVersion &&
        (entry.buildNumber ?? undefined) === next.buildNumber,
    ),
  );
  if (isCurrent) {
    console.log(`${app.name}: ${version} is already current`);
    continue;
  }

  const nextURLs = new Set(nextVersions.map((entry) => entry.downloadURL));
  app.versions = [
    ...nextVersions,
    ...(app.versions ?? []).filter(
      (entry) =>
        entry.version !== (internal ?? version) || !nextURLs.has(entry.downloadURL),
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