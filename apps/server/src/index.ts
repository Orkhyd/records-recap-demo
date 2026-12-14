import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { apiTokenProblem, createApp } from "./api/app.ts";
import { ChartPicker } from "./chart/picker.ts";
import { type Config, isTelegramConfigured, loadConfig, scrobbleSourceKind } from "./config.ts";
import { Repository } from "./db/repository.ts";
import { openDatabase } from "./db/schema.ts";
import { errorMessage } from "./http.ts";
import { LastfmClient } from "./lastfm/client.ts";
import { AlbumMetadataResolver } from "./lastfm/metadata.ts";
import { MusicBrainzClient } from "./lastfm/musicbrainz.ts";
import { ListenBrainzClient } from "./listenbrainz/client.ts";
import { NoopNotifier } from "./notifier/noop.ts";
import { TelegramNotifier } from "./notifier/telegram.ts";
import type { Notifier } from "./notifier/types.ts";
import { PollHealthMonitor } from "./poll-health.ts";
import { Poller, type ScrobbleSource } from "./poller.ts";
import { RelistenAdvisor } from "./relisten/advisor.ts";

function main(config: Config): void {
  const tokenProblem = apiTokenProblem(config.apiToken, process.env.NODE_ENV);
  if (tokenProblem) {
    console.error(`Refusing to start: ${tokenProblem}`);
    process.exit(1);
  }
  if (config.databasePath !== ":memory:") {
    mkdirSync(dirname(config.databasePath), { recursive: true });
  }
  const repo = new Repository(openDatabase(config.databasePath));

  let poller: Poller | null = null;
  let advisor: RelistenAdvisor | null = null;
  let resolver: AlbumMetadataResolver | null = null;
  const pollNow = async () => {
    if (!poller) {
      throw new Error("No scrobble source is configured");
    }
    resolver?.clearNegativeCache();
    return poller.pollOnce();
  };

  const listenbrainz = config.listenbrainzUsername
    ? new ListenBrainzClient({
        username: config.listenbrainzUsername,
        token: config.listenbrainzToken,
      })
    : null;
  const chartPicker = new ChartPicker({ repo, history: listenbrainz });

  const notifier: Notifier =
    config.telegramBotToken && config.telegramChatId
      ? new TelegramNotifier({
          botToken: config.telegramBotToken,
          chatId: config.telegramChatId,
          repo,
          onPoll: pollNow,
          onRelisten: async () => {
            if (!advisor) {
              throw new Error("No scrobble source is configured");
            }
            return advisor.suggestNow();
          },
          onChartDraw: (chart, excludeId) => chartPicker.draw(chart, excludeId),
          extensionUrl: config.publicUrl ? `${config.publicUrl}/extension/records-recap.xpi` : null,
        })
      : new NoopNotifier();

  const sourceKind = scrobbleSourceKind(config);
  const sourceName = sourceKind === "listenbrainz" ? "ListenBrainz" : "Last.fm";
  if (sourceKind) {
    let source: ScrobbleSource;
    let lastfm: LastfmClient | null = null;
    if (listenbrainz) {
      source = listenbrainz;
    } else {
      lastfm = new LastfmClient({
        apiKey: config.lastfmApiKey as string,
        username: config.lastfmUsername as string,
      });
      source = lastfm;
    }
    resolver = new AlbumMetadataResolver({ lastfm, musicbrainz: new MusicBrainzClient() });
    advisor = new RelistenAdvisor({ repo, notifier, resolver });
    poller = new Poller({
      repo,
      source,
      resolver,
      notifier,
      advisor,
    });
    console.log(`Polling ${sourceName} every ${Math.round(config.pollIntervalMs / 1000)}s`);
  } else {
    console.warn(
      "LISTENBRAINZ_USERNAME (or LASTFM_API_KEY / LASTFM_USERNAME) not set: polling disabled",
    );
  }
  if (!isTelegramConfigured(config)) {
    console.warn("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set: Telegram disabled");
  }
  if (!config.apiToken) {
    console.warn("API_TOKEN not set: HTTP API accepts unauthenticated requests");
  }

  const app = createApp({
    repo,
    apiToken: config.apiToken,
    diaryTargetYear: config.diaryTargetYear,
    telegramEnabled: notifier.enabled,
    poller: poller ? { pollOnce: pollNow } : null,
    allowedOrigins: config.allowedOrigins,
    extensionXpiPath: config.extensionXpiPath,
  });

  const server = Bun.serve({ port: config.port, hostname: config.host, fetch: app.fetch });
  notifier.start();

  const health = new PollHealthMonitor({
    notifier,
    sourceName,
    threshold: config.pollAlertAfterFailures,
  });
  const runPoll = () => {
    poller
      ?.pollOnce()
      .then(() => health.recordSuccess())
      .catch((error) => {
        console.error(`Poll failed: ${errorMessage(error)}`);
        return health.recordFailure(error);
      });
  };
  const timer = poller ? setInterval(runPoll, config.pollIntervalMs) : null;
  runPoll();

  const shutdown = async () => {
    if (timer) {
      clearInterval(timer);
    }
    await notifier.stop();
    server.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  console.log(`records-recap listening on http://${config.host}:${config.port}`);
}

main(loadConfig());
