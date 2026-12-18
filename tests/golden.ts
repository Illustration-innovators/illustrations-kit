/* The samples' release IDs. A change here means every client's release IDs
   change too (or the sample itself changed): AGENTS.md, "Byte stability",
   says when that may happen and what it takes. */

export const GOLDEN: Record<string, string> = {
  "sample-document": "bbe40fd71854956440c93b30411c5f299235671fe072754dc036f8294ddb5097",
  "sample-one": "7b43ff401ddc1f9f52c140021bbaa71638354214f91c8fbcbc18945897de146f",
  "sample-runs": "9e98764c37a3745df2a62059a535bb7726ccdeb72677a7ae58c7dab7d38adbb7",
};

/* The samples' release IDs on the next channel, as kit 0.6.0 built them
   (preview/next): the Dev channel must leave them as they are. */
export const GOLDEN_NEXT: Record<string, string> = {
  "sample-document": "dfd3ca9cbced2f4d970c08206dd9eb35c7fc22f3d7741945e4b01f6c5ca9b44d",
  "sample-one": "fb22b215e6e73cd47fef872733dcab12b8463a74fa99a99017c4c5f6f9e444a5",
  "sample-runs": "6737df00331ea2d5e5efd059389b9d0242cc6abfc03e9d08f58e408ef356102b",
};
