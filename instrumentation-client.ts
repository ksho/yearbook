// Visitor counts, through PostHog. Next runs this file in the browser on every page load, the
// passphrase page included. With either variable unset it does nothing, and they are set for
// Production only, so local work and preview deployments never show up as visitors.
const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST

if (token && host) {
  // Its own download, so no page waits for it. If it is blocked or fails, nobody is counted
  // and nothing else changes.
  import('posthog-js')
    .then(({ default: posthog }) => {
      posthog.init(token, {
        api_host: host,
        // Counts the first page and every move to another one, but not the album's own
        // #photo= updates, which leave the path alone.
        defaults: '2026-08-30',

        // Page views and page leaves only. A photo's filename is all that keeps its public URL
        // private, so nothing that could carry one may be sent: not the #photo= in a shared
        // link, not the image a visitor clicked, not a recording of the screen.
        disable_capture_url_hashes: true,
        autocapture: false,
        rageclick: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        capture_performance: false,
        capture_exceptions: false,
        disable_session_recording: true,
        disable_surveys: true,

        // Never asks PostHog for settings or extra scripts, so nothing above can be switched
        // back on from its dashboard.
        advanced_disable_flags: true,
        disable_external_dependency_loading: true,
      })
    })
    .catch(() => {})
}
