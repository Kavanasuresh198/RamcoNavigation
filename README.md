# Ramco Cements — Facility Navigator

GPS-based outdoor turn-by-turn navigation for the Ramco Cements facility.

## Locations
- LSS
- Admin Block
- Time Office
- CCR Building
- Lorry Yard
- TPP
- School Ground
- Main Building

## Files
- `app.py`        — Flask backend, routing engine
- `campus.json`   — Facility map (58 nodes, 143 directed edges)
- `index.html`    — Frontend UI
- `script.js`     — Map, GPS, voice, QR scanner
- `requirements.txt`
- `render.yaml`   — Deploy to Render.com

## Run Locally
```
pip install -r requirements.txt
python app.py
```
Open http://localhost:5000

## Deploy to Render
Push all files to a GitHub repo, connect to Render, it will auto-deploy using render.yaml.
