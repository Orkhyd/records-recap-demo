import { defineConfig } from "wxt";

export default defineConfig({
  manifestVersion: 3,
  imports: false,
  manifest: ({ browser }) => ({
    name: "Records Recap",
    description: "Rate completed albums and append releases to your RYM diary.",
    permissions: ["storage", "tabs", "alarms", "notifications"],
    host_permissions: ["https://rateyourmusic.com/*"],
    optional_host_permissions: ["http://*/*", "https://*/*"],
    action: { default_title: "Open Records Recap" },
    icons: { 48: "icon.png" },
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "records-recap@local",
              strict_min_version: "128.0",
              data_collection_permissions: { required: ["none"] },
            },
          },
        }
      : {}),
  }),
});
