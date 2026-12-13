# The Flash runtimes' containers

The images the Flash oracles run, built here with podman or docker by
`oracle/containers.ts` on first use:

| Image | Runtime | Run by |
| --- | --- | --- |
| `adl` | AIR's adl: the AIR SDK 51.5.1.1's Windows runtime (64-bit), and the SDK's amxmlc on OpenJDK 21 | `oracle/air-tools.ts`: `oracle/flash.ts`, `tests/context3d/oracle.ts` and `tests/conformance/air.ts`, and amxmlc alone for the context3d oracles that capture the host's display (composition, viewport, stage layout) |
| `fp32` | Flash Player 32.0.0.465's Windows projectors, release and debug | `oracle/projector.ts` |
| `fp11` | Flash Player 11.9.900.170's Windows projectors, release and debug | `oracle/projector.ts` |
| `wine` | their base: Wine 11.0 (WineHQ) on `debian:trixie-slim`, a 64-bit prefix with the Microsoft core fonts and Windows XP's version, fonts, Xvfb, PipeWire with a null sink | |

`common/` holds what the images share: the X display, the entrypoints'
helpers, the projectors' entrypoint. The scripts copied into the images run
inside them; everything on the host is TypeScript.

```sh
pnpm flash:build [adl|fp32|fp11|wine...]       # build (again) and stop; adl by default
node oracle/containers.ts run adl adl app.xml . -- arg   # adl <descriptor> [root dir] [-- arguments]
node oracle/containers.ts run adl amxmlc -output App.swf App.as
node oracle/containers.ts shell adl            # bash in a container, on its X display
node oracle/containers.ts --prune              # remove images of older sources
node oracle/projector.ts fp32-debug movie.swf --timeout 10 > traces.txt
node oracle/projector.ts fp32 movie.swf --timeout 10 --capture 2:frame.png
```

An image's tag is a hash of its sources, its base's and `common/`'s
(`localhost/swf2es-flash-<image>:<hash>`), so that a change to them builds
it again on the next run; `--prune` removes the tags left behind.

## Licences

The Containerfiles and scripts here are swf2es's own, under the Apache
License 2.0. **The runtimes are not.** No Adobe or HARMAN binary is in
swf2es: each image downloads its runtime as it is built, from a pinned
version's URL, and the build fails unless the download has the sha256 the
Containerfile pins. By building an image you accept the licence of what it
downloads:

- the AIR SDK (adl): HARMAN's AIR SDK licence, which its downloads page,
  <https://airsdk.dev>, asks to be acknowledged; the SDK's
  `AIR SDK license.pdf` is in the image, at `/opt/airsdk`;
- Flash Player (fp32, fp11): Adobe's Flash Player licence. Adobe ended
  Flash Player in 2020; the projectors come from Adobe's download server,
  or the Internet Archive's copy of the same URL;
- the Microsoft core fonts (wine), installed by winetricks: the Microsoft
  TrueType core fonts EULA;
- Wine (LGPL-2.1) and Debian's packages and fonts: their own licences.

The first build asks on the terminal whether you accept them; elsewhere
(scripts, agents) set `SWF2ES_FLASH_ACCEPT_LICENSES=yes`. The images are
built on each machine and never published: pushing one to a registry,
public or private, would redistribute Adobe's and HARMAN's software.

## Requirements

- Linux with podman (rootless is fine) or docker (`SWF2ES_CONTAINER`
  chooses). Elsewhere the engine's host network is a VM's, and the oracles
  need a desktop's adl in `SWF2ES_ADL` and `SWF2ES_AMXMLC`.
- Network access while an image builds: about 900 MB of packages and the
  runtime's download (the AIR SDK is 600 MB, of which the image keeps 80).
- Disk: the base image is 3.0 GB; adl adds 0.3 GB, each projector image
  0.05 GB. A build takes some minutes; after it a run starts in under a
  second.

## Runs

Each run is a container of its own, so runs go in parallel. The current
directory is mounted at its own path and the tool runs there; an absolute
path in an argument, or after `=` in one, or in a comma-separated list
there, is mounted at its own path too (its nearest existing directory).
Containers use the host's network, so that a runtime reaches the oracle's
server on the host's loopback; their X displays listen on socket files
only, as abstract sockets would be shared with the host's.

Killing a run ends its container, even with SIGKILL to its process group
(as `oracle/flash.ts` ends adl): the launcher holds a pipe on the
container's standard input, and the container ends everything in it when
that closes. `SWF2ES_FLASH_TIMEOUT=<seconds>` ends a run after that
long, with status 124.

adl's traces need `<traceToConsole>true</traceToConsole>` in the
descriptor; they come on stderr, lines ending in `\r\r\n`, mostly as adl
exits. Never put an `mm.cfg` in the adl image's Wine profile: it takes the
traces away from stderr. AIR runs one instance of an application id at a
time, but each container is a machine of its own.

The debug projectors' traces (their `flashlog.txt`, through an `mm.cfg`
the fp images keep) come on stdout as they are written; their dialogs for
uncaught errors are off unless `--dialogs`. A projector's run ends with
the projector, at the SWF's `fscommand("quit")` for one, or at `--timeout`
with status 124.

## GPU

By default the images draw on the CPU, with Mesa's llvmpipe on Xvfb, the
same on every machine. Stage3D (`renderMode` direct) runs on Direct3D 9
through Wine's wined3d, there on llvmpipe, and some of
`tests/context3d`'s probes differ from their references, drawn on a GPU,
in the last bit. `SWF2ES_FLASH_GPU=/dev/dri/renderD<n>` gives the
container that GPU's render node: the display is then Xwayland on a
headless Weston drawing on it with Mesa's driver in the image (Intel, AMD
and others Mesa drives; not NVIDIA's own driver). `ls -l /dev/dri/by-path`
tells which node is which GPU.

## Engines and SELinux

- Rootless podman or docker: the container's root is you, so what a
  runtime writes to a mount is yours.
- Rootful docker: the entrypoint runs the runtime as your user
  (`HOST_UID`, `HOST_GID`).
- SELinux: containers run with label confinement off
  (`--security-opt label=disable`), as toolbox's do. A `:z` mount would
  relabel the mounted tree on the host, the directories under your home
  that a run names among them, which a launcher must not do to your files.

## Against a desktop's adl

On the player's cases (`tests/player/run.ts --update`), the container
gives byte for byte what a desktop's adl under Wine 11.0 gives, but for
device text, which AIR draws through Wine's X11 driver and so follows the
X session: the X server and the desktop's Xft settings move a pixel by 1
here and there. A desktop's adl on a plain Xvfb gives the container's
pixels exactly.
