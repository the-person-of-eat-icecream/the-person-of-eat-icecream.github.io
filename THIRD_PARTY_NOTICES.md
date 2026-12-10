# Third-party notices

## PaperMod

This blog uses the unmodified [PaperMod Hugo theme](https://github.com/adityatelange/hugo-PaperMod), maintained as a pinned Git submodule at `themes/PaperMod`.

PaperMod is licensed under the MIT License. Copyright and license text are retained in `themes/PaperMod/LICENSE`. The theme includes its own notices for bundled components. The deployed footer retains the Hugo and PaperMod credits.

Local extensions consist of the Chinese site configuration, content, typography overrides, taxonomy and 404 templates, build checks, and deployment scripts. `layouts/_partials/head.html` is derived from PaperMod's head template with theme CSS inlined for reliable page rendering. Theme submodule sources are not edited.

## Hugo

[Hugo](https://github.com/gohugoio/hugo) is a separately downloaded build tool, licensed under Apache-2.0. Its binary is not committed to this repository or deployed to the website. The installer verifies the official release checksums.

## Previous template

Earlier revisions used a Distill-based template and Python-Markdown. Those runtime assets and build dependencies have been removed in the PaperMod migration. Their original notices remain available in the Git history.
