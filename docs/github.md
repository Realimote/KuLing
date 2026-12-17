# 将 KuLing 推送到 GitHub

目标仓库为 [Realimote/KuLing](https://github.com/Realimote/KuLing)，SSH 地址为 `git@github.com:Realimote/KuLing.git`。以下命令适用于 Bash。先确认 GitHub 上已创建该仓库，当前 SSH 身份具备写入权限。

## 准备源码包

已有 `dist/kuling-0.3.0-source.zip` 且此后未改动源码时，可直接跳到下一节。需要重新生成时，在原项目目录运行以下命令。

```sh
npm install
npm run package:source
unzip -Z1 dist/kuling-0.3.0-source.zip
```

源码包不含个人博客、依赖目录、安装包、旧 Git 备份或本机 Git 历史。`kuling-0.3.0.zip` 是 Obsidian 安装包，两个文件用途不同。

## 首次从这份工作区推送

当前目录没有可用的 Git 历史，或者不确定远端是否已有提交时，可以先克隆远端。这样能保留远端已有的提交，且原项目目录中的个人文章不会被复制。

假设原项目文件夹名是 `KuLing`。在它的上级目录执行下列命令。`KuLing-publish` 应是一个新目录。如果目标已存在，请换一个新名字。任一步报错时先处理错误，再继续。

```sh
git clone git@github.com:Realimote/KuLing.git KuLing-publish
cd KuLing-publish
git remote -v
git branch --show-current
unzip -o ../KuLing/dist/kuling-0.3.0-source.zip
```

若远端为空，Git 可能提示克隆了空仓库。此时可运行 `git branch -M main` 将初始分支命名为 `main`。已有提交时保留克隆得到的默认分支。

旧版 0.1.0 使用的 `src/question-modal.ts` 已由新版浮窗和侧栏代替。下面这一步仅在它与旧版文件完全一致时暂存删除。如果该文件经过独立修改，请先比较并迁移需要保留的内容。

```sh
if [ -f src/question-modal.ts ] && [ "$(git hash-object src/question-modal.ts)" = "86e4639db1dc8e7d2b7f5eb8b7f7089122672f39" ]
then
  git rm -- src/question-modal.ts
fi
```

暂存项目文件，检查变更、提交身份和目标仓库。

```sh
git add -- .gitignore README.md CHANGELOG.md build.mjs manifest.json package.json styles.css tsconfig.json docs src tests
git status --short
git diff --cached --check
git diff --cached --stat
git diff --cached
git config user.name
git config user.email
```

确认暂存内容不含博客、个人笔记、密钥或构建产物。若远端已有自定义 README 或忽略规则，先合并需要保留的内容并再次暂存。提交使用的姓名与邮箱会出现在 Git 历史中。

```sh
git commit -m "Update KuLing to 0.3.0 and document setup and publishing"
git push -u origin HEAD
git status -sb
git log -1 --oneline
```

`HEAD` 指当前检出的分支。推送后可在 GitHub 对照最新提交的短哈希。建议在 `KuLing-publish` 中继续开发，后续可直接使用下面的日常流程。

## 已有正确绑定的本地仓库

如果 `git status` 正常、`git remote -v` 指向上述仓库，且本地已有与远端一致的分支历史，可以直接在该目录工作。先确认当前分支及已有暂存内容，再执行以下命令。

```sh
git status -sb
git remote -v
npm test
npm run build
git add -- .gitignore README.md CHANGELOG.md build.mjs manifest.json package.json styles.css tsconfig.json docs src tests
git diff --cached --check
git diff --cached --stat
git commit -m "Update KuLing code and documentation"
git push -u origin HEAD
```

`.gitignore` 只对未跟踪文件生效。若个人文章过去已经被跟踪，先用 `git ls-files` 确认，再用 `git rm --cached -- "文章文件名.md"` 停止跟踪。此操作保留本机文件，已发布的历史提交仍会包含旧版本。

## 遇到问题

| 提示 | 处理方式 |
| --- | --- |
| `Could not resolve host` 或 `Could not resolve hostname` | 检查网络和 DNS，恢复后用 `git ls-remote origin` 验证连接 |
| `Permission denied (publickey)` | 执行 `ssh -T git@github.com`，检查认证账号、SSH 密钥和仓库权限 |
| `Repository not found` | 确认仓库已创建、路径正确，并且当前账号有访问权限 |
| `non-fast-forward` | 执行 `git fetch origin` 和 `git log --oneline --graph --all -15` 检查差异。同一历史上的分支可在工作区干净时运行 `git pull --rebase origin 当前分支名`，解决冲突后再推送 |
| 默认分支受保护 | 用 `git switch -c update-kuling-0.3.0` 创建分支，推送后在 GitHub 发起 Pull Request |

## 提供插件下载

推送源码后，可在 GitHub 的 Releases 中创建与 `manifest.json` 版本一致的标签 `0.3.0`，将本次验证过的 `dist/kuling-0.3.0.zip` 作为附件上传。GitHub 自动生成的源码压缩包需要先构建才能安装。
