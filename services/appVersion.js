/**
 * Latest published mobile build, for Help → "Check for Updates". Read from the
 * environment so a release needs no code change.
 */
function appVersion() {
  return {
    latestVersion: process.env.APP_LATEST_VERSION || '2.5.0',
    minimumVersion: '2.4.0',
    downloadUrl: process.env.APP_DOWNLOAD_URL || '',
    notes: process.env.APP_UPDATE_NOTES || '',
  };
}

module.exports = { appVersion };
