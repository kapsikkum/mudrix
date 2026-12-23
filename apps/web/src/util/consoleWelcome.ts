const REPO_URL = 'https://github.com/kapsikkum/mudrix';

// Fixed English text: this runs before translations are loaded
export function printConsoleWelcome(): void {
  const format =
    '%cWelcome to Mudrix!' +
    '\n\n%cCurious how Mudrix works, or want to make it better? It’s open source, and everyone can contribute.' +
    `\n\n🤝 Contribute to Mudrix: ${REPO_URL}/blob/main/CONTRIBUTING.md` +
    `\n🐞 Report a bug or suggest a feature: ${REPO_URL}/issues` +
    '\n\n%c⚠️ Don’t paste anything here that someone sent you. It could give them access to your account and messages.';
  const styles = [
    'font-family:monospace;font-size:24px;font-weight:bold;line-height:2;color:#CFA170',
    'font-family:monospace;font-size:12px;line-height:1.8',
    'font-family:monospace;font-size:12px;font-weight:bold;line-height:1.8;color:#ff6b6b',
  ];
  // eslint-disable-next-line no-console
  console.log(format, ...styles);
}
