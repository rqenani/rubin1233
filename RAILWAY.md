# Deploy (Railway - No Docker)
- Variables: DATA_DIR=/app/data
- Volume: mount /app/data
- Build: `npm install` (runs postinstall to install server deps)
- Start: `npm start`
- Health: /api/diag
