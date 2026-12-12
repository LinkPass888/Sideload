# Sideload

LinkPass 应用的侧载入口页与 AltSource。

- Source: <https://linkpass888.github.io/Sideload/source.json>
- Apps: Kazumi、CarCanvas、AirBeep
- Support: AltStore、SideStore、Feather

## 结构

```
index.html            入口页（纯静态，无构建步骤）
source.json           AltSource 源，由脚本生成
assets/apps/*.png     应用图标
scripts/sync-source.mjs  从上游 Release 拉取最新 IPA
.github/workflows/sync.yml  定时 + 事件触发的同步
```

## 更新源

```bash
GITHUB_TOKEN=… node scripts/sync-source.mjs
```

脚本读取 `source.json` 的 `apps[].bundleIdentifier`，到下表对应仓库取最新的稳定 Release，
写入 `version` / `date` / `downloadURL` / `size` / `sha256` / `localizedDescription`。

| Bundle ID | 仓库 |
| --- | --- |
| `com.linkpass.kazumi` | LinkPass888/Kazumi-Swift |
| `com.carcanvas.wq` | LinkPass888/CarCanvas |
| `com.linkpass888.airbeep` | LinkPass888/AirBeep |

GitHub Actions 每 12 小时跑一次；检测到新版本会提交 `source.json`，
Pages 直接从 `main` 分支根目录发布。

## 更新延迟

| 路径 | 延迟 | 状态 |
| --- | --- | --- |
| Kazumi-Swift / CarCanvas / AirBeep 发布后 dispatch | 约 1 分钟 | 已接入 |
| 定时轮询 | 最长 12 小时 | 一直生效，是主要兜底 |

同步 workflow 本身监听 `repository_dispatch`（`upstream-release`），
上游发布 job 末尾调用一次即可。那段 yaml 已经加在
`Kazumi-Swift/.github/workflows/release.yaml`、
`CarCanvas/.github/workflows/build-ipa.yml` 和
`AirBeep/.github/workflows/release-unsigned.yml` 的 release job 末尾。
三处都是 best effort（`continue-on-error: true`），dispatch 失败不影响已发布的版本，只是退回轮询。

### Token

`SIDELOAD_TOKEN` 已存在于 Kazumi-Swift、CarCanvas、AirBeep 三个仓库的
Settings → Secrets and variables → Actions 里。三个仓库用的是同一个 fine-grained PAT：

- Repository access：只勾 `LinkPass888/Sideload`
- Permissions：`Contents: Read and write`，其余 No access

三个仓库内置的 `GITHUB_TOKEN` **不能跨仓库使用**，所以必须用 PAT。
PAT 过期或被撤销后，三个仓库的 dispatch 会一起失效，需要重新生成并更新这三处。

## 本地预览

```bash
python -m http.server 8080
```