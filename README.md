# w.

wujunru 的中文个人博客，使用 [Hugo](https://gohugo.io/) 和 [PaperMod](https://github.com/adityatelange/hugo-PaperMod) 主题。

线上地址：https://the-person-of-eat-icecream.github.io/

包含文章列表、中文全文搜索、分类、年份归档、关于页、文章目录、代码复制、上下篇导航、深浅色模式、RSS、站点地图和 404 页面。文章在构建时生成 HTML，关闭 JavaScript 也可阅读。

## 本地构建和预览

需要 Python 3.12 或更高版本。首次获取仓库时需要同时拉取主题子模块：

```sh
git submodule update --init --recursive
python3 scripts/build.py
python3 scripts/check.py
python3 -m http.server 8000 --directory dist --bind 127.0.0.1
```

打开 http://127.0.0.1:8000/。修改文件后重新运行构建并刷新页面。

构建脚本会在首次运行时，将 `.hugo-version` 指定的官方 Hugo 二进制下载到 `.tools/hugo`，并校验 SHA-256。支持 macOS 和 Linux，不修改系统安装，也不需要 pip 依赖。主题通过 Git 子模块固定在仓库记录的版本。`.tools/`、`dist/` 和 Hugo 缓存不提交到 Git。

## 修改站点资料

编辑 `hugo.toml`：

- `title`、`params.author` 和 `params.description` 为站点资料。
- `params.homeInfoParams` 为首页介绍。
- `menus.main` 为导航菜单。
- `baseURL` 为正式网址；GitHub Actions 构建时使用 Pages 返回的地址。

关于页正文在 `content/about.md`。`assets/css/extended/custom.css` 调整中文字体、图片图注和表格等阅读细节，并在宽屏文章页使用右侧吸附目录；窄屏保留正文上方的折叠目录。主题颜色沿用 PaperMod。

`layouts/_partials/head.html` 覆盖主题的页面头部，将完整主题 CSS 内联到 HTML 中，避免外部样式请求失败或发布缓存错配造成无样式页面。升级主题时，需要对照上游 `head.html` 同步检查这个覆盖文件。

`static/assets/css/` 保留切换前的样式文件，供仍缓存旧 HTML 的访问者使用；新页面直接使用内联样式。

## 写新文章

在 `content/posts/` 中添加 Markdown 文件，文件名和 `slug` 保持一致。示例：

```markdown
---
title: 我的第一篇文章
slug: my-first-post
date: 2026-12-10
categories: [视觉感知]
summary: 一句话介绍这篇文章。
---

从这里开始写正文。

## 第一个小标题

支持 Markdown、代码块、表格、脚注和 HTML。
```

文章地址为 `/posts/my-first-post/`。四篇迁移文章保留原有 slug、正文和图片地址。首页按发布日期倒序排列，最新文章显示在上方；文章不设置 `weight` 置顶权重。正文二级和三级标题自动进入目录。

分类使用 `categories` 列表，按文章自动生成。没有文章的预设分类可以在 `content/categories/<分类名>/_index.md` 中定义。项目配图放在 `assets/projects/`，正文继续使用 `/assets/projects/...`；Hugo 会将这些资源映射到相同的公开地址。

搜索索引为 `/index.json`，仅包含文章；RSS 继续使用 `/feed.xml`，归档、搜索和关于页不进入订阅。

## 发布到 GitHub Pages

仓库的 `.github/workflows/deploy.yml` 在推送 `main` 后自动拉取主题、安装固定版本 Hugo、构建、校验链接并发布 `dist/`。GitHub 仓库 **Settings → Pages → Build and deployment → Source** 应设为 **GitHub Actions**。

```sh
git add <修改的文件>
git commit -m "更新博客"
git push origin main
```

在 GitHub Actions 查看 **Build and deploy blog** 工作流。构建脚本和检查脚本同时适用于本地与 CI。

## 更新主题和 Hugo

主题更新：`git submodule update --remote themes/PaperMod`，检查后提交新的子模块版本。Hugo 更新：修改 `.hugo-version`，再运行 `python3 scripts/install_hugo.py`、构建及校验。

第三方许可说明见 `THIRD_PARTY_NOTICES.md`。PaperMod 的许可随主题子模块保留。
