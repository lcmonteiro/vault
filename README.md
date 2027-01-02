# Split Vault

A small web app, installable from the browser, that keeps your credentials and confidential
files split across
private repositories on different providers (GitHub, GitLab, Codeberg, any Forgejo or
Gitea). No provider can read the credentials, or holds enough to rebuild them.

```
entries -> AES-256-GCM -> codec-share, shaped by the stamp -> one share per provider
```

There is no server: the app is static files, and the browser talks to each provider's API.

## What opens the vault

All three are needed:

| piece | where it is |
| --- | --- |
| enough shares (any 2 of 3, for example) | one in each repository |
| the stamp, a random 512 byte file | your devices, and the copy you download |
| the passphrase | only with you |

- The encrypted vault is coded so that 100 independent frames rebuild it. When any two providers
  must open it, each gets 51 frames that no other has: two together hold 102, two to spare,
  and one alone is 49 short. (With *k* providers needed, each gets `100 / k` rounded down,
  plus one.) Every group of providers is checked before anything is sent.
- One stamp serves all your devices.
- [codec-share](https://github.com/lcmonteiro/codec-share) splits and stamps. Its coding
  hides, it **is not encryption**, so the entries are encrypted before. The AES key comes
  from the passphrase (PBKDF2-SHA256, 600 000 rounds) together with the stamp.
- A codec stamp comes from a 64 bit seed. The stamp here joins parts of 8 independent ones,
  for 512 bits, and is still a regular codec-share stamp file. The kind is `MESSAGE`, the
  densest one that depends on the seed: `FULL` gives everybody the same stamp.
- The app refuses public repositories, and any setup where one server would hold enough shares.
- More than half of the shares are always needed, so two devices cannot complete two
  different saves, and an old version is noticed.
- Each file also keeps the share of the save before, so an interrupted save loses nothing.

### Files

Any file up to 10 MB. Each one is encrypted with its own random key (AES-256-GCM), which is
kept in the vault, then split like the vault and with the same stamp. The shares go to the
folder `vault.share.files` of each repository. Every provider must answer to add a file;
after that, any two open it. Replacing a repository makes the shares of all files again.

Providers see how many files there are and about how large, not their names, types or content.

**Losing the stamp and every device, or the passphrase, loses the vault.** There is no recovery.

## Use

Open the app and choose *Create a vault*. It takes three steps:

1. **Passphrase.** What you do after it is kept encrypted, so you can leave the app to fetch
   a token and go on later.
2. **Repositories.** Connect two or more providers. Three, with any two opening the vault,
   survives losing one. For each, the app links to the pages that create a private repository
   and a token:
   - GitHub: fine-grained token for that repository, *Contents: read and write*
   - GitLab: token with the `api` scope
   - Codeberg, Forgejo, Gitea: token with *repository: read and write*
3. **Stamp.** Download the file and keep it away from those repositories.

On another device, choose *I already have one*, with the same repositories, stamp and passphrase.

A self-hosted server must allow cross-origin (CORS) API calls from the app's address.

## Run

```bash
npm start        # http://localhost:8080, installable from there
```

To install it on a phone it must be on HTTPS. The *Publish* workflow puts `app/` on GitHub
Pages: enable Pages with *GitHub Actions* as source, then run it by hand. Pages sites are
public even when the repository is private (and private repositories need a paid plan).
The site holds only the code. Whoever serves the app could change it to steal what you
type, so host it somewhere you trust.

## Limits

- It does not protect from malware, or a browser extension that reads pages, on your device.
- Providers see when you save, and the repositories keep the old shares in their history.
- Replacing a repository does not erase the share that the old one holds.
- Deleting a file removes its shares and its key from the current vault, but the repositories
  keep old versions in their history.
- The passphrase cannot be changed yet.

## Development

Plain JavaScript modules, no dependencies and no build.

| file | what it does |
| --- | --- |
| `app/js/vault.js` | open, save, conflicts, changing repositories |
| `app/js/shares.js` | split, and the file kept in each repository |
| `app/js/crypto.js` | encryption, keys, stamp |
| `app/js/files.js` | confidential files |
| `app/js/codec.js` | the codec-share WebAssembly module |
| `app/js/hosts.js` | GitHub, GitLab, Gitea and Forgejo |
| `app/js/ui.js` | unlock, entries and settings |
| `app/js/setup.js`, `connect.js` | the three steps, and connecting a repository |
| `app/js/dom.js` | buttons, fields, sheets |
| `demo/` | the same app over simulated repositories (`node demo/build.mjs`) |

```bash
npm test                 # unit tests
node tests/e2e.cjs       # in a browser, against fakes of the APIs (needs playwright)
```

`app/codec-share.wasm` is the committed build of codec-share at
`78e1846ac8ffc01eaa8fa39217bc83c537eae8af` (MIT).
