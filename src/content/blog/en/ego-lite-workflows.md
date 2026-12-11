---
title: "Five months later: ego lite is becoming a local workspace for agents"
description: Upgraded to 0.6.4.33 and tested a complete workflow—persistent state, uploads, popups, in-page requests, downloads, and default Cookie-read protection.
date: 2026-12-12
tags:
  - AI
  - tools
  - review
kind: Essay
---

In July, I published a [hands-on ego lite review](/en/blog/ego-lite-review/). My verdict then was that its Snapshot, login-state inheritance, and isolated Spaces all held up, but it still felt like a very good automation tool rather than a complete working environment for an agent.

Five months and many releases later, I upgraded my machine to **0.6.4.33**, the latest build offered through its stable update channel (Chromium 158, embedded Node 26.13.0). This is a new review, not a rerun of the old token-compression tests. I wanted to answer one question:

**Can an agent finish an entire browser workflow and deliver a file, rather than merely reporting that it clicked everything?**

A version note first: the website listed **0.6.5.26 (Staged rollout)** on December 11, while the updater installed 0.6.4.33. Features from that staged release—including per-Profile proxies and WebRTC leak protection—are therefore outside this hands-on review.

## One complete workflow in 1.027 seconds

I built a controlled local test site. No third-party uptime to blame, no real accounts at risk. The workflow covered:

1. Fill in a draft, end the script, then read it back from a new Node.js process.
2. Upload a local file.
3. Open a popup simulating a human approval step.
4. Send a same-origin POST in the page's context.
5. Download the result and save it to an absolute path.
6. Read an open Shadow DOM and check a full-page snapshot for content below the fold.

Everything ran sequentially in one Space:

| Step | Observed result |
| --- | --- |
| State across processes | A new process read back the same draft, filename, and Shadow DOM result |
| Upload | `evidence.txt`, 41 bytes, correct MIME type |
| Popup | A new Page `p2` appeared and exposed `APPROVAL_POPUP_OK` |
| In-page request | HTTP 200, intact JSON at the server, test Cookie included |
| Download | `ego-result.txt` saved successfully and read back byte-for-byte |
| Page understanding | The full-page snapshot included the off-screen marker and `NEBULA-42` inside open Shadow DOM |

The whole sequence took **1.027 seconds**. That is a local controlled result with no model-thinking time and no public-network claim. What it demonstrates is that these APIs compose with very little glue—not that every web job takes a second.

![The local Ego Workflow Lab: draft state, upload, and a same-origin request carrying the test Cookie](/images/blog/ego-lite-workflows/01-workflow-lab.webp)

The API is now pleasantly artifact-oriented:

```js
const popupPromise = page.waitForEvent("popup");
await page.click("#popup");
const popup = await popupPromise;

const response = await page.fetch("/api/echo", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ task: "ego-workflow", approved: true }),
});

const downloadPromise = page.waitForEvent("download");
await page.click("#download");
const download = await downloadPromise;
await download.saveAs("/absolute/path/ego-result.txt");
```

`page.fetch()` is not a fresh, anonymous request from Node. It uses the page's `window.fetch`, retaining same-origin Cookies, service workers, and browser CORS. For sites that show data behind a login but offer no export button, that gets much closer to a useful finish line than scraping another screenful of buttons.

## Space is becoming a task manager

In the previous review, Space mainly meant “it doesn't steal my tabs.” The bigger change now is that Space is starting to manage the whole task lifecycle.

According to the [release notes](https://lite.ego.app/changelog) from 0.6.3.12 through 0.6.4.28, the Space menu groups items into **Needs attention, Done, and Running**, with live previews. Spaces can be pinned, closed, or cleaned up after completion, and existing tabs can move into another Space. Background work can ask for attention without taking focus. The overview supports drag ordering and restoration after a restart.

I did not click through each of those native menus, so those are release-note facts, not claimed test results. What I did verify again is the foundation underneath them: **every CLI invocation starts a new Node process, but the Space, page, and unsubmitted draft survive.** A second script acquired the same Space and read exactly what the first had entered.

That matters more than opening a few extra tabs. An agent can gather material, a person can review it, and a later command can resume the same working state instead of restarting from a blank browser. It is not permanent storage: ordinary agent task Spaces close after 30 minutes without a command by default, and an explicit `finish()` needs `keep` to retain pages.

## Cookie reads are locked by default—not a universal safety shield

The most interesting result was this pair:

```text
page.fetch("/api/echo")        → 200, cookieSeen: true
page.cdp("Network.getCookies") → Reading cookies is not allowed
```

Automation can keep using the page's login state, but by default it cannot bulk-read Cookies through Node CDP's `Network.getCookies`, `Network.getAllCookies`, or `Storage.getCookies`. Version 0.6.4.22 introduced that default restriction, with an `about:flags` override for users who need it.

I used only a non-HttpOnly test Cookie that I created on my local fixture; no real site's credentials were read. Nor does this prove that an agent is suddenly safe:

- Page requests still carry your identity and permissions.
- Non-HttpOnly Cookies may still be visible to page JavaScript.
- The user can re-enable CDP Cookie reads.
- This blocks a convenient bulk-export path; it is not a full permission or approval system.

**Reusing a login and freely extracting that login are different things.** This is a sensible boundary, but consequential actions still need human approval.

## The everyday browser is catching up too

The last few months were not only about agent APIs. The release notes also include several practical browser upgrades:

- **Vertical tabs and tab groups**, added in 0.6.0.12—useful when Spaces and ordinary tabs multiply.
- **Broader browser imports**, gradually adding Safari, Firefox, Arc, Dia, Comet, Opera, Vivaldi, Yandex, Zen, and others, followed by many fixes for passwords, Cookies, extensions, and partially damaged source data.
- **Passkeys and DRM**, including Passkeys in the macOS iCloud Keychain and protected audio/video playback. Once DRM content loads, agent screenshots, recording, and printing are restricted.
- **Windows is now in beta**: the official site offers a Windows (beta) download, release notes, and installation documentation. This review only tested macOS, so I am not extrapolating a Windows experience verdict.
- **An optional chat sidebar**, added in 0.6.3.12 and off by default when introduced; 0.6.4.22 added unread counts and “Add to chat” for selected page text. I did not enable the experimental flag, so this is not on my passed-test list.

Ego lite is clearly developing along two tracks at once: a daily browser and a workspace for agents.

## Three workflows worth trying now

**Finish tasks with files.** Research, reconciliation, reporting, and collection jobs can follow “signed-in page → in-page request → download or `saveAs` → local verification.” The result is an inspectable artifact rather than an unverifiable chat summary.

**Use the browser as a human handoff point.** The agent handles the mechanical steps, then calls `handOff()` for a login, CAPTCHA, or approval; the person acts, and work resumes in the same Space. My popup test verified the page mechanics. Real human takeover should still mean the person acts—not the agent guessing.

**Hand over the page you already found.** “Move tab to Space” is more natural than launching a blank instance: you locate the right working context, then let the agent continue. Combined with task states, the browser starts to resemble a work queue rather than a pile of tabs.

## Verdict

In July, ego lite felt like a very capable browser for agents. With 0.6.4.33, the direction is clearer: **a local agent execution environment with a browser UI**.

The meaningful progress is not another animation or the homepage's new 47–63% speed claim. It is the increasingly complete loop: preserve state, operate pages, carry identity, handle popups, read and write files, return control to a person, and lock the easiest Cookie-export path by default.

It is still not an AI browser that works out of the box—you bring your own agent and model, and shared-login risk has not disappeared. But if you already work through an agent CLI, ego lite now deserves a move from “test tool” to a real place in the daily workflow.
