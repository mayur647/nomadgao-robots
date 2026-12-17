# NomadGao robots

Small programs that run on GitHub's computers for NomadGao and The Hotpot House:

- **Media library** (`library.mjs`): tags the photos and videos in a shared Google Drive folder with Claude, and files new uploads into the right folders (it moves files; it never deletes).
- **Spark render** (`render.mjs`): cuts reels, covers and post images for Reel Studio.
- **Shoot checker** (`run.mjs`): looks at new shoots and sends feedback.

They read and write only through Reel Studio's API and a Google service account. All keys are GitHub secrets; none are in this code. Run logs show counts only, and the batch details kept between runs are encrypted.
