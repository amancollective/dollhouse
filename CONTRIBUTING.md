# Contributing to Dollhouse

Thanks for helping. Dollhouse changes photos that buyers rely on. Changes that keep every staged photo honest (labelled, with its original, and with the room itself left as it is) are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Dollhouse uses only what comes with Node. It needs ffmpeg on the same computer to read photos and add the label.

```bash
npm run dev     # the app at http://localhost:8080
npm test        # run the tests (they use a pretend image service)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the app, its API and the downloads. |
| `src/providers.js` | Sends a photo and instructions to OpenAI, fal or Replicate with your key, and brings back the staged photo. |
| `src/prompt.js` | The instructions for each room type and style, which tell the model to add furniture and leave the room alone. |
| `src/images.js` | Reads photos with ffmpeg, sizes them, and stamps the "Virtually staged" label. |
| `src/store.js` | Listings, photos, staged versions and settings, kept in the data folder. |
| `src/zip.js` | Builds the download of approved photos and their originals. |
| `site/app/` | The app: upload, stage, compare, approve and download. Also the demo. |
| `test/` | Tests using Node's built-in test runner and a pretend image service. |

## Guidelines

- **Always labelled.** Every staged photo carries a "Virtually staged" label by default, and its original goes with it.
- **Furniture, not repairs.** Instructions add furniture and decor only. They never remove or change walls, windows, floors, views or damage.
- **A person approves.** Nothing is downloaded for a listing until someone has compared it with the original and approved it.
- **No dependencies.** The server uses only Node, plus ffmpeg for photos; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
