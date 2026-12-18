# Safe Blog — Legal Pages (offline backups)

These HTML files are generated from `services/legalPages.js` and are the exact pages the backend
serves publicly after deployment.

| File | Hosted URL | Alias |
| --- | --- | --- |
| `privacy_policy.html` | https://safeblog-be.wearepartnerha.workers.dev/privacy | `/privacy-policy` |
| `account_deletion.html` | https://safeblog-be.wearepartnerha.workers.dev/account-deletion | `/delete-account` |
| `terms.html` | https://safeblog-be.wearepartnerha.workers.dev/terms | — |

Regenerate after editing `services/legalPages.js` (run from the repository root):

```powershell
node -e "const fs=require('fs');const l=require('./services/legalPages');fs.writeFileSync('playstore/legal/privacy_policy.html',l.privacyPolicyHtml());fs.writeFileSync('playstore/legal/account_deletion.html',l.accountDeletionHtml());fs.writeFileSync('playstore/legal/terms.html',l.termsHtml());"
```

Contact shown on all pages: **himanshuapps.dev@gmail.com**
