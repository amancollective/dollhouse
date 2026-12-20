<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/dollhouse-logo-on-dark.svg">
    <img src="assets/brand/dollhouse-logo.svg" alt="Dollhouse" width="300">
  </picture>
</p>

<p align="center"><b>Furnished listing photos in minutes, not weeks.</b><br>Dollhouse adds furniture to photos of empty rooms with an image AI service you choose (OpenAI, fal or Replicate, with your own key). It labels every staged photo as virtually staged, keeps the original beside it, and runs on your own computer or server.</p>

<p align="center">
  <a href="https://amancollective.github.io/dollhouse/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#staging-honestly">Staging honestly</a>
</p>

![Dollhouse comparing a made-up empty living room with the same room virtually staged with a sofa, rug and plant, beside the room and style settings and two staged versions, one approved.](docs/example.png)

## What it does

Empty rooms look small and cold in listing photos, and real staging costs thousands and takes days. Dollhouse lets an agent or photographer stage the photos themselves, room by room, in a few minutes.

- **Listings and photos.** Make a listing, drop in photos of its empty rooms (JPEG, PNG or WebP).
- **Room and style.** For each photo, choose the room (living room, bedroom, office and more) and a style (modern, Scandinavian, mid-century and more), and add anything else you want, such as "a desk by the window".
- **Stage, compare, approve.** Stage a photo, slide between the original and the staged version, try another version if you don't like it, and approve the one you'll use.
- **Download for the listing.** One zip with each approved staged photo, labelled, its original beside it, and a short note about the staging.
- **Your own key, your own limit.** Dollhouse sends photos to the service you choose with your key, so you pay that service directly at its prices. It stops at the number of photos a month you set (100 to start with).
- **Yours.** Photos stay on your computer or server. Nothing goes anywhere except the photo you choose to stage, to the service you chose.

[Try the demo](https://amancollective.github.io/dollhouse/app/) to see it with made-up rooms. Staging in the demo is pretend.

## Staging honestly

Buyers rely on listing photos. Dollhouse is built to add furniture, not to change the home:

- **Only furniture.** The instructions sent with each photo ask for furniture and decor only, and say to leave walls, windows, floors, ceilings, fixtures, the view and any marks or damage exactly as they are, in the same light and from the same angle. You can read them in [src/prompt.js](src/prompt.js).
- **You check every photo.** Image AI gets things wrong sometimes: a window can move or a floor can change colour. Compare each version with the original before you approve it, and don't approve one that changes the room.
- **Labelled.** Every staged photo you view or download has "Virtually staged" stamped in the corner. You can change the words or turn the label off in **Settings**, but most MLS rules require staged photos to be marked, so mark them another way if you do.
- **Originals kept.** The download always includes the original of each photo, so you can show it alongside the staged one.

Check your MLS and local rules before you publish staged photos.

## Install it

You need a key for one image service:

| Service | What to use |
| --- | --- |
| [OpenAI](https://platform.openai.com) | An API key that can use image editing. Leave the model empty for OpenAI's default image model. |
| [fal](https://fal.ai) | A fal API key and an image-editing model id, such as `fal-ai/flux-pro/kontext`. |
| [Replicate](https://replicate.com) | An API token and an image-editing model as `owner/name`, such as `black-forest-labs/flux-kontext-pro`. |

Check the service's own site for its prices. Each time you stage a photo is one request.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Paste your OpenAI key when Render asks for `DOLLHOUSE_OPENAI_KEY` (or leave it empty and enter a key in **Settings** later). Photos are kept on a small disk, which needs one of Render's paid plans. Sign in with the `DOLLHOUSE_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t dollhouse .
docker run -d -p 8080:8080 -v dollhouse-data:/data \
  -e DOLLHOUSE_PASSWORD='choose-a-long-password' \
  dollhouse
```

**On your own computer:** you need [Node.js](https://nodejs.org) 22 or newer and [ffmpeg](https://ffmpeg.org/download.html) (on a Mac with Homebrew: `brew install ffmpeg`).

```bash
git clone https://github.com/amancollective/dollhouse.git
cd dollhouse
npm start
```

Open [http://localhost:8080](http://localhost:8080), go to **Settings**, choose your image service and paste your key. Then add a listing and its photos.

## Settings

In the app, under **Settings**: the image service, its key and model, the label and the number of photos a month. On the server:

| Setting | What it does |
| --- | --- |
| `DOLLHOUSE_PASSWORD` | The password. Needed on any server. Without it, Dollhouse only answers on the computer it runs on. |
| `DOLLHOUSE_OPENAI_KEY`, `DOLLHOUSE_FAL_KEY`, `DOLLHOUSE_REPLICATE_KEY` | Optional. A service key, instead of entering it in the app. |
| `DOLLHOUSE_SECRET` | Optional. Signs your sign-in cookie. Set a long random value so sign-ins survive restarts. |
| `DOLLHOUSE_DATA_DIR` | Where photos and settings are kept. Default `./data`. |
| `DOLLHOUSE_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

Keys are kept in `config.json` in the data folder, readable only by the account running Dollhouse, and are never sent to the browser. Photos are resized to at most 2048 pixels across and their camera details (including location) are removed when you add them.

## Making changes

```bash
npm test     # photos, staging with each service (pretend), labels, approving, downloads and sign-in
```

The tests need ffmpeg. The services are pretend ones in `test/helpers.js`, so the tests spend nothing. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Dollhouse is made by **Aman Dudeja**. If you'd like it set up for your brokerage, or a fractional CFO to look at the numbers behind your business, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Dollhouse is released under the [GNU Affero General Public Licence v3.0](LICENSE). You can use it and change it for free. If you change it and offer it to other people as a hosted service, you must share your changes under the same licence. We chose the AGPL so improvements to a tool that sits between agents and the photos buyers see stay open for everyone.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The rooms in the demo are made up. OpenAI, fal and Replicate are trademarks of their owners, and Dollhouse isn't connected with them. The Dollhouse name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome, especially from agents and photographers using Dollhouse on real listings. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
