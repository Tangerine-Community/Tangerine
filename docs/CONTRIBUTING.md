# How to Contribute Documentation

Documentation in Tangerine is managed using the same process as all code contributions. In short, all changes should be completed within a feature-branch or fork of Tangerine and submitted as a pull request to the `main` branch.

## Documentation Overview

Tangerine documentation is written using Markdown as the standard source. Documentation is compiled using MkDocs and is available within GitHub Pages. Links are as follows:

- GitHub Pages: [https://docs.tangerinecentral.org/](https://docs.tangerinecentral.org/#!index.md)

## Documentation Standards

All documentation must be created and published using Markdown (.md) files and must reside in the `docs/` folder or a subdirectory of the `docs` folder.

### Adding your Document to the Navigation

Please follow the instructions on the [MkDocs Documentation](https://www.mkdocs.org/#adding-pages) for adding pages to the navigation. The `mkdocs.yml` file can be found at the root level of the Tangerine repository.

```YAML
...
nav:
    - Home: index.md
    - About: about.md
...
```

## Setting up your Environment for Local Documentation Development

Because the documentation is Markdown, you do not need a full development environment to add or change a page. To build the docs locally you need Python 3. In the top level `Tangerine` directory, install the dependencies. These are the same packages the documentation build uses (`.github/workflows/build-docs.yml`).

```bash
pip install mkdocs-material mkdocs-minify-plugin
pip install -r mkdocs-requirements.txt
```

`mkdocs-requirements.txt` installs the awesome-pages, redirects and git-revision-date-localized plugins. The plugins `mkdocs.yml` enables are `search`, `awesome-pages`, `minify` and `redirects`.

If a command fails, run it again. Then start the local server from the `Tangerine` root directory, not from `docs/`:

```bash
mkdocs serve
```

The site is at `http://127.0.0.1:8000`.

## Help links

The editor links to `https://docs.tangerinecentral.org/help/<id>/`. Each id is a redirect in the `redirect_maps` table of `mkdocs.yml`. If you rename or move a page that a help id points to, update that table. A server test (`server/src/modules/help-links.spec.js`) fails when a help id points to a missing page or heading.
