/* ============================================================
   Ramco Navigator — script.js
   Leaflet map | Arrow marker | Completed/remaining route
   Satellite toggle | Voice | GPS current location | QR scan
   ============================================================ */

/* ------------------------------------------------------------------ */
/*  FACILITY NODE COORDINATES (named locations only)                   */
/* ------------------------------------------------------------------ */

const CAMPUS_NODES = {
  "loc_001": { "name": "LSS",           "lat": 11.363448734630609, "lng": 79.23411508861852 },
  "loc_002": { "name": "Admin Block",   "lat": 11.364507793425602, "lng": 79.23258859260102 },
  "loc_003": { "name": "Time office",   "lat": 11.36532739741564,  "lng": 79.23087337752304 },
  "loc_004": { "name": "CCR Building",  "lat": 11.362780299114988, "lng": 79.23157944145908 },
  "loc_005": { "name": "Lorry Yard",    "lat": 11.36115198034986,  "lng": 79.22910040708075 },
  "loc_006": { "name": "TPP",           "lat": 11.363783449307164, "lng": 79.22902041971122 },
  "loc_007": { "name": "School Ground", "lat": 11.36477159973181,  "lng": 79.22141549121443 },
  "loc_008": { "name": "Main Building", "lat": 11.36285123336188,  "lng": 79.2211512427184  }
};

/* ------------------------------------------------------------------ */
/*  STATE                                                              */
/* ------------------------------------------------------------------ */

let session_id      = null;
let watchId         = null;
let totalSteps      = 0;
let currentStep     = 0;
let destName        = "";
let allLocations    = [];

let lastLat     = null;
let lastLng     = null;
let userHeading = -1;
let compassHeading = -1;

// Use phone compass if available (works even when standing still)
function startCompass() {
  if (typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function') {
    DeviceOrientationEvent.requestPermission().then(state => {
      if (state === 'granted') listenOrientation();
    }).catch(() => {});
  } else {
    listenOrientation();
  }
}

function listenOrientation() {
  window.addEventListener('deviceorientationabsolute', handleOrientation, true);
  window.addEventListener('deviceorientation', handleOrientation, true);
}

function handleOrientation(e) {
  let heading = null;
  if (e.webkitCompassHeading !== undefined && e.webkitCompassHeading !== null) {
    heading = e.webkitCompassHeading;           // iOS
  } else if (e.absolute && e.alpha !== null) {
    heading = (360 - e.alpha) % 360;            // Android absolute
  }
  if (heading !== null && !isNaN(heading)) {
    compassHeading = heading;
    userHeading = heading;
  }
}

let routeNodeIds  = [];
let roadGeometry  = [];

/* ------------------------------------------------------------------ */
/*  MAP SETUP                                                          */
/* ------------------------------------------------------------------ */

let map, streetLayer, satelliteLayer, isSatellite = false;
let arrowMarker    = null;
let routeRemaining = null;
let routeCompleted = null;
let waypointMarkers = [];
let userCentered   = true;

function initMap() {
  // Centre on Ramco facility
  map = L.map("map", {
    center: [11.36358, 79.22873],
    zoom: 16,
    zoomControl: true,
    attributionControl: false
  });

  streetLayer = L.tileLayer(
    "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    { maxZoom: 20 }
  ).addTo(map);

  satelliteLayer = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 20 }
  );

  // Plot all named facility nodes as dots
  Object.entries(CAMPUS_NODES).forEach(([id, node]) => {
    const dot = L.divIcon({
      className: "",
      html: `<div class="waypoint-dot" style="opacity:0.6"></div>`,
      iconSize: [12, 12],
      iconAnchor: [6, 6]
    });
    L.marker([node.lat, node.lng], { icon: dot })
      .bindPopup(`<b>${node.name}</b>`)
      .addTo(map);
  });

  map.on("dragstart", () => {
    userCentered = false;
    document.getElementById("recenter-btn").classList.add("show");
  });
}

function toggleMapLayer() {
  const btn = document.getElementById("map-toggle");
  if (isSatellite) {
    map.removeLayer(satelliteLayer);
    streetLayer.addTo(map);
    btn.textContent = "🛰 SATELLITE";
    isSatellite = false;
  } else {
    map.removeLayer(streetLayer);
    satelliteLayer.addTo(map);
    btn.textContent = "🗺 STREET";
    isSatellite = true;
  }
}

function recenterMap() {
  if (lastLat !== null) {
    map.setView([lastLat, lastLng], 18);
    userCentered = true;
    document.getElementById("recenter-btn").classList.remove("show");
  }
}

/* ------------------------------------------------------------------ */
/*  ARROW MARKER                                                       */
/* ------------------------------------------------------------------ */

function createArrowIcon(heading) {
  const h = heading >= 0 ? heading : 0;
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36">
      <circle cx="18" cy="18" r="14" fill="#00d4ff" fill-opacity="0.25" stroke="#00d4ff" stroke-width="1.5"/>
      <circle cx="18" cy="18" r="7"  fill="#00d4ff"/>
      <polygon points="18,4 22,16 18,13 14,16"
               fill="white" transform="rotate(${h}, 18, 18)"/>
    </svg>`;
  return L.divIcon({
    className: "",
    html: svg,
    iconSize: [36, 36],
    iconAnchor: [18, 18]
  });
}

function updateArrowMarker(lat, lng, heading) {
  const icon = createArrowIcon(heading);
  if (!arrowMarker) {
    arrowMarker = L.marker([lat, lng], { icon, zIndexOffset: 1000 }).addTo(map);
  } else {
    arrowMarker.setLatLng([lat, lng]);
    arrowMarker.setIcon(icon);
  }
  if (userCentered) {
    map.setView([lat, lng], map.getZoom());
  }
}

/* ------------------------------------------------------------------ */
/*  ROUTE DRAWING                                                      */
/* ------------------------------------------------------------------ */

function drawRoute(nodeIds, completedUpTo) {
  if (routeRemaining) { map.removeLayer(routeRemaining); routeRemaining = null; }
  if (routeCompleted) { map.removeLayer(routeCompleted); routeCompleted = null; }
  waypointMarkers.forEach(m => map.removeLayer(m));
  waypointMarkers = [];

  if (nodeIds.length < 2) return;

  function getSegmentCoords(stepIdx) {
    const wps = roadGeometry[stepIdx];
    if (wps && wps.length >= 2) return wps;
    const fromId = nodeIds[stepIdx];
    const toId   = nodeIds[stepIdx + 1];
    const a = CAMPUS_NODES[fromId], b = CAMPUS_NODES[toId];
    if (!a || !b) return [];
    return [[a.lat, a.lng], [b.lat, b.lng]];
  }

  const doneCoords = [];
  const leftCoords = [];

  for (let i = 0; i < nodeIds.length - 1; i++) {
    const seg = getSegmentCoords(i);
    if (i < completedUpTo) {
      doneCoords.push(...seg);
    } else {
      if (leftCoords.length === 0 && doneCoords.length > 0) {
        leftCoords.push(doneCoords[doneCoords.length - 1]);
      }
      leftCoords.push(...seg);
    }
  }

  if (doneCoords.length >= 2) {
    routeCompleted = L.polyline(doneCoords, {
      color: "#4a5568", weight: 4, opacity: 0.7, dashArray: "6 6"
    }).addTo(map);
  }

  if (leftCoords.length >= 2) {
    routeRemaining = L.polyline(leftCoords, {
      color: "#00d4ff", weight: 6, opacity: 0.95
    }).addTo(map);
  }

  // Only show dots for named nodes (loc_*)
  nodeIds.forEach((id, idx) => {
    const n = CAMPUS_NODES[id];
    if (!n) return;
    const isDone = idx < completedUpTo;
    const isDest = idx === nodeIds.length - 1;
    const isNext = idx === completedUpTo + 1;

    let cls = "waypoint-dot";
    if (isDone) cls += " done";
    if (isDest) cls += " dest";

    const size   = isDest ? [16,16] : [12,12];
    const anchor = isDest ? [8,8]   : [6,6];

    const dotIcon = L.divIcon({
      className: "",
      html: `<div class="${cls}"></div>`,
      iconSize: size, iconAnchor: anchor
    });

    const m = L.marker([n.lat, n.lng], { icon: dotIcon })
      .bindPopup(`<b>${n.name}</b>${isDest ? "<br><i>🏁 Destination</i>" : ""}${isNext ? "<br><i>▶ Next waypoint</i>" : ""}`)
      .addTo(map);
    waypointMarkers.push(m);
  });

  if (completedUpTo === 0) {
    const allPts = [...doneCoords, ...leftCoords];
    if (allPts.length >= 2) {
      map.fitBounds(L.polyline(allPts).getBounds(), { padding: [50, 50] });
      userCentered = false;
      document.getElementById("recenter-btn").classList.add("show");
    }
  }
}

/* ------------------------------------------------------------------ */
/*  SPEAK                                                              */
/* ------------------------------------------------------------------ */

function speak(text) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const utt = new SpeechSynthesisUtterance(text);
  utt.lang  = "en-IN";
  utt.rate  = 0.93;
  utt.pitch = 1.0;
  window.speechSynthesis.speak(utt);
}

/* ------------------------------------------------------------------ */
/*  LISTEN                                                             */
/* ------------------------------------------------------------------ */

function listen() {
  return new Promise((resolve, reject) => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { reject("not_supported"); return; }
    setVoiceStatus("listening");
    const rec = new SR();
    rec.lang = "en-IN"; rec.interimResults = false; rec.maxAlternatives = 3;
    rec.onresult = e => { setVoiceStatus("idle"); resolve(Array.from(e.results[0]).map(r => r.transcript.trim().toLowerCase())); };
    rec.onerror  = e => { setVoiceStatus("idle"); reject(e.error); };
    rec.onend    = ()  => setVoiceStatus("idle");
    rec.start();
  });
}

/* ------------------------------------------------------------------ */
/*  MATCH SPOKEN TEXT                                                  */
/* ------------------------------------------------------------------ */

function matchLocation(transcripts) {
  for (const transcript of transcripts) {
    const cleaned = transcript.toLowerCase().replace(/[^a-z0-9 ]/g, "");
    let best = null, bestScore = 0;
    for (const loc of allLocations) {
      const locName  = loc.name.toLowerCase().replace(/[^a-z0-9 ]/g, "");
      const locWords = locName.split(" ");
      const spoken   = cleaned.split(" ");
      const overlap  = locWords.filter(w => spoken.some(s => s.includes(w) || w.includes(s))).length;
      const score    = overlap / locWords.length;
      const contains = cleaned.includes(locName) || locName.includes(cleaned);
      const fs = contains ? 1 : score;
      if (fs > bestScore) { bestScore = fs; best = loc; }
    }
    if (bestScore >= 0.4) return best;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  HEADING                                                            */
/* ------------------------------------------------------------------ */

function computeHeading(lat1, lng1, lat2, lng2) {
  const r = d => d * Math.PI / 180;
  const dLng = r(lng2 - lng1);
  const x = Math.sin(dLng) * Math.cos(r(lat2));
  const y = Math.cos(r(lat1)) * Math.sin(r(lat2)) - Math.sin(r(lat1)) * Math.cos(r(lat2)) * Math.cos(dLng);
  return (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
}

/* ------------------------------------------------------------------ */
/*  VOICE FLOW                                                         */
/* ------------------------------------------------------------------ */

let voiceFlowActive = false;

async function runVoiceSetup() {
  voiceFlowActive = true;
  setVoiceFlowVisible(true);

  const startMatched = await askVoiceLocation("start");
  if (!startMatched) { voiceFlowActive = false; return; }

  const destMatched = await askVoiceLocation("dest");
  if (!destMatched)  { voiceFlowActive = false; return; }

  setVoicePrompt("✅ Both set. Starting navigation...");
  speak("Starting navigation now.");
  await delay(2200);
  voiceFlowActive = false;
  startNavigation();
}

async function askVoiceLocation(which) {
  const isStart = which === "start";

  if (isStart) {
    const q = "Select your starting point. Shall I use your current location? Say yes to use GPS, or say the name of your starting location.";
    setVoicePrompt(q); speak(q); await delay(3800);
    try {
      const t = await listen();
      setVoicePrompt('Heard: "' + t[0] + '"');
      const isYes = t.some(x => x.includes("yes")||x.includes("yeah")||x.includes("sure")||x.includes("ok")||x.includes("current")||x.includes("my location")||x.includes("here")||x.includes("use my"));
      if (isYes) {
        setVoicePrompt("📡 Using your GPS location...");
        speak("Sure, using your current GPS location.");
        await useCurrentLocationAsync();
        checkStartReady(); return { fromGPS: true };
      }
      const direct = matchLocation(t);
      if (direct) {
        document.getElementById("start-select").value = direct.id;
        document.getElementById("start-select").classList.add("voice-set");
        setVoicePrompt("✅ Start: " + direct.name);
        speak("Got it. Starting location is " + direct.name + ".");
        checkStartReady(); await delay(2600); return direct;
      }
      setVoicePrompt("❓ Could not match. Asking again...");
      speak("Sorry, I could not find that. Let me ask again."); await delay(2500);
    } catch(e) {
      if (e === "not_supported") { speak("Voice not supported. Please use dropdowns."); return null; }
    }
  }

  const question = isStart ? "Please say your starting location clearly." : "Where do you want to go? Please say your destination.";
  let matched = null, attempts = 0;
  while (!matched && attempts < 3) {
    attempts++;
    setVoicePrompt(question); speak(question); await delay(3200);
    try {
      const t = await listen();
      setVoicePrompt('Heard: "' + t[0] + '" — matching...');
      matched = matchLocation(t);
      if (matched) {
        const selId = isStart ? "start-select" : "dest-select";
        document.getElementById(selId).value = matched.id;
        document.getElementById(selId).classList.add("voice-set");
        setVoicePrompt("✅ " + (isStart ? "Start" : "Destination") + ": " + matched.name);
        speak("Got it. " + (isStart ? "Starting location is " : "Destination is ") + matched.name + ".");
        checkStartReady(); await delay(2600);
      } else {
        const r = attempts < 3 ? "Sorry, try again." : "Please use the dropdown below.";
        setVoicePrompt("❓ Could not match. " + (attempts < 3 ? "Retrying..." : "Use dropdown."));
        speak(r); await delay(3000);
      }
    } catch(e) {
      if (e === "not_supported") { speak("Voice not supported."); return null; }
      return null;
    }
  }
  checkStartReady(); return matched;
}

/* ------------------------------------------------------------------ */
/*  GPS CURRENT LOCATION                                               */
/* ------------------------------------------------------------------ */

function useCurrentLocation() { useCurrentLocationAsync(); }

function useCurrentLocationAsync() {
  return new Promise(resolve => {
    const btn = document.getElementById("gps-locate-btn");
    btn.disabled = true; btn.innerText = "📡 Locating...";
    setGpsStatus("waiting", "Getting your current position...");
    navigator.geolocation.getCurrentPosition(
      async pos => {
        try {
          const res  = await fetch("/nearest_location", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({lat:pos.coords.latitude,lng:pos.coords.longitude}) });
          const data = await res.json();
          if (data.error) { setGpsStatus("error",data.error); speak(data.error); btn.disabled=false; btn.innerText="📍 Use My Current Location"; resolve(null); return; }
          document.getElementById("start-select").value = data.location_id;
          document.getElementById("start-select").classList.add("voice-set");
          setVoicePrompt("📍 " + data.name + " (" + Math.round(data.distance_m) + "m away)");
          setGpsStatus("active","Location found: " + data.name);
          speak("Your current location is " + data.name + ".");
          btn.disabled=false; btn.innerText="✅ " + data.name;
          checkStartReady(); resolve(data);
        } catch(e) { setGpsStatus("error","Could not reach server."); btn.disabled=false; btn.innerText="📍 Use My Current Location"; resolve(null); }
      },
      () => { setGpsStatus("error","GPS denied."); speak("Could not get location. Allow GPS."); btn.disabled=false; btn.innerText="📍 Use My Current Location"; resolve(null); },
      { enableHighAccuracy:true, timeout:15000, maximumAge:0 }
    );
  });
}

/* ------------------------------------------------------------------ */
/*  UI HELPERS                                                         */
/* ------------------------------------------------------------------ */

const delay = ms => new Promise(r => setTimeout(r, ms));

function setVoiceStatus(state) {
  const btn = document.getElementById("voice-input-btn");
  const mic = document.getElementById("mic-icon");
  if (state === "listening") { btn.classList.add("listening"); mic.innerText = "🔴"; setVoicePrompt("Listening..."); }
  else { btn.classList.remove("listening"); mic.innerText = "🎙️"; }
}
function setVoicePrompt(msg) { const e = document.getElementById("voice-prompt"); if (e) e.innerText = msg; }
function setVoiceFlowVisible(show) { document.getElementById("voice-flow").style.display = show ? "block" : "none"; }
function toggleVoiceFlow() {
  const vf = document.getElementById("voice-flow");
  if (vf.style.display === "block") {
    vf.style.display = "none";
    voiceFlowActive = false;
  } else {
    vf.style.display = "block";
    setVoicePrompt("Press the mic and speak your location.");
  }
}
function setGpsStatus(state, msg) {
  document.getElementById("gps-dot").className = "gps-dot " + state;
  document.getElementById("gps-text").innerHTML = msg;
}
function checkStartReady() {
  const s = document.getElementById("start-select").value;
  const d = document.getElementById("dest-select").value;
  document.getElementById("start-btn").disabled = !(s && d && s !== d);
}

/* ------------------------------------------------------------------ */
/*  LOAD LOCATIONS                                                     */
/* ------------------------------------------------------------------ */

async function loadLocations() {
  try {
    const res = await fetch("/locations");
    const raw = await res.json();
    allLocations = raw.map(l => ({ id: l.id.trim().replace(/\r/g,""), name: l.name.trim().replace(/\r/g,"") }));
    const ss = document.getElementById("start-select");
    const ds = document.getElementById("dest-select");
    allLocations.forEach(l => { ss.appendChild(new Option(l.name, l.id)); ds.appendChild(new Option(l.name, l.id)); });
    // Only auto-start when user manually changes BOTH dropdowns — not during voice flow
    [ss, ds].forEach(sel => sel.addEventListener("change", () => {
      checkStartReady();
      if (voiceFlowActive) return;   // voice flow will call startNavigation itself
      const s = ss.value, d = ds.value;
      if (s && d && s !== d) startNavigation();
    }));
  } catch(e) { setGpsStatus("error","Could not load facility data."); }
}

/* ------------------------------------------------------------------ */
/*  PAGE LOAD                                                          */
/* ------------------------------------------------------------------ */

window.onload = async function() {
  initMap();
  if (!navigator.geolocation) { setGpsStatus("error","Geolocation not supported."); return; }
  setGpsStatus("waiting","Ready.");
  await loadLocations();
  await delay(600);
  speak("Welcome to Ramco Navigator. Use voice, GPS, or the dropdowns to begin.");
};

/* ------------------------------------------------------------------ */
/*  START NAVIGATION                                                   */
/* ------------------------------------------------------------------ */

async function startNavigation() {
  const start = document.getElementById("start-select").value.trim();
  const dest  = document.getElementById("dest-select").value.trim();
  // selectedOptions[0].text can be empty when value is set programmatically — look up from allLocations
  const destLoc = allLocations.find(l => l.id === dest);
  destName = destLoc ? destLoc.name : (document.getElementById("dest-select").selectedOptions[0]?.text?.trim() || dest);
  if (!start || !dest || start === dest) return;
  document.getElementById("start-btn").disabled = true;
  setGpsStatus("waiting","Starting navigation...");

  try {
    const res  = await fetch("/start_navigation", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({start,destination:dest}) });
    const data = await res.json();
    if (data.error) { setGpsStatus("error","Error: "+data.error); speak("Error: "+data.error); document.getElementById("start-btn").disabled=false; return; }

    session_id   = data.session_id;
    totalSteps   = data.total_steps;
    currentStep  = 0;
    routeNodeIds = data.route;
    roadGeometry = data.road_geometry || [];
    lastLat = null; lastLng = null; userHeading = -1;
    lastSpokenInstruction = ""; lastSpokenAnnounceType = "";
    lastSpokenDist = -1; lastStepSpoken = -1;
    preWarnSpoken = new Set(); continueSpokenAt = -1;

    drawRoute(routeNodeIds, 0);

    document.getElementById("setup-card").style.display        = "none";
    document.getElementById("instruction-banner").classList.add("show");
    document.getElementById("stop-wrap").style.display         = "block";
    document.getElementById("map").classList.add("nav-active");
    map.invalidateSize();

    updateProgress(0);
    speak("Navigation started. Heading to " + destName + ". Acquiring GPS signal.");
    setGpsStatus("waiting","Acquiring GPS signal...");

    watchId = navigator.geolocation.watchPosition(sendLocation, gpsError, { enableHighAccuracy:true, maximumAge:0, timeout:30000 });
    startCompass();
  } catch(e) {
    setGpsStatus("error","Server connection failed."); speak("Could not connect to server.");
    document.getElementById("start-btn").disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/*  SEND GPS TO SERVER                                                 */
/* ------------------------------------------------------------------ */

let lastSpokenInstruction  = "";
let lastSpokenAnnounceType = "";
let lastSpokenDist         = -1;
let lastStepSpoken         = -1;
let preWarnSpoken          = new Set();
let continueSpokenAt       = -1;

async function sendLocation(position) {
  const lat      = position.coords.latitude;
  const lng      = position.coords.longitude;
  const accuracy = Math.round(position.coords.accuracy || 999);

  if (lastLat !== null && lastLng !== null) {
    const dLat = (lat - lastLat) * 111000;
    const dLng = (lng - lastLng) * 111000 * Math.cos(lat * Math.PI / 180);
    const moveDist = Math.sqrt(dLat * dLat + dLng * dLng);
    if (moveDist > 2.5 && compassHeading < 0) {
      userHeading = computeHeading(lastLat, lastLng, lat, lng);
    }
  }
  lastLat = lat; lastLng = lng;

  updateArrowMarker(lat, lng, userHeading);

  const accColor = accuracy < 15 ? "#00ff9d" : accuracy < 35 ? "#ffb800" : "#ff4d6d";
  const accLabel = accuracy < 15 ? "GPS: High" : accuracy < 35 ? "GPS: Medium" : "GPS: Low";
  setGpsStatus("active",
    `Tracking · ${userHeading >= 0 ? Math.round(userHeading) + "°" : "no heading"} · `
    + `<span style="color:${accColor}">${accLabel} (±${accuracy}m)</span>`
  );

  try {
    const res  = await fetch("/update_location", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({ session_id, lat, lng, heading: userHeading, accuracy })
    });
    const data = await res.json();
    if (data.error) { setGpsStatus("error", "Session error."); return; }
    if (data.instruction === "Navigation complete.") { showArrived(); return; }

    const instruction  = data.instruction;
    const distance     = Math.round(data.distance);
    const step         = data.step ?? currentStep;
    const announceType = data.announce_type || "continue";

    if (step !== currentStep) {
      currentStep = step;
      drawRoute(routeNodeIds, step);
    }

    // Smart speech — mirrors Google Maps behaviour
    const instrKey = announceType + "|" + instruction;

    if (announceType === "current") {
      if (instrKey !== lastSpokenInstruction) {
        speakNav(instruction);
        lastSpokenInstruction  = instrKey;
        lastSpokenAnnounceType = announceType;
        preWarnSpoken          = new Set();
        continueSpokenAt       = -1;
      }
    } else if (announceType === "upcoming") {
      const warnKey60 = instrKey + "|60";
      const warnKey20 = instrKey + "|20";
      if (distance <= 65 && distance > 30 && !preWarnSpoken.has(warnKey60)) {
        preWarnSpoken.add(warnKey60);
        speakNav(instruction);
        lastSpokenInstruction = instrKey;
      } else if (distance <= 25 && !preWarnSpoken.has(warnKey20)) {
        preWarnSpoken.add(warnKey20);
        speakNav(instruction);
        lastSpokenInstruction = instrKey;
      }
    } else {
      if (step !== lastStepSpoken) {
        lastStepSpoken   = step;
        continueSpokenAt = distance;
        speakNav(instruction);
        lastSpokenInstruction = instrKey;
      } else if (continueSpokenAt > 0 && continueSpokenAt - distance >= 100) {
        continueSpokenAt = distance;
        speakNav(instruction);
        lastSpokenInstruction = instrKey;
      }
    }

    document.getElementById("instruction-text").innerText = instruction;
    document.getElementById("banner-distance").innerText  = distance + " m";
    document.getElementById("step-badge").innerText       = "STEP " + (step + 1);
    updateProgress(step);
    updateBearingOverlay(data.target_bearing, userHeading);

  } catch(e) {
    setGpsStatus("error", "Connection lost. Retrying...");
  }
}

function speakNav(text) {
  if (!document.getElementById("voice-toggle")?.checked) return;
  window.speechSynthesis && window.speechSynthesis.cancel();
  const utt  = new SpeechSynthesisUtterance(text);
  utt.lang   = "en-IN";
  utt.rate   = 0.95;
  utt.pitch  = 1.0;
  window.speechSynthesis && window.speechSynthesis.speak(utt);
}

function updateBearingOverlay(targetBear, userHead) {
  let el = document.getElementById("bearing-overlay");
  if (!el) {
    el = document.createElement("div");
    el.id = "bearing-overlay";
    el.style.cssText = `
      position:fixed; bottom:160px; right:14px; width:48px; height:48px;
      background:rgba(13,25,41,0.88); border:2px solid #00d4ff;
      border-radius:50%; display:flex; align-items:center; justify-content:center;
      z-index:2000; font-size:22px; transition:transform 0.3s;
      box-shadow:0 2px 12px rgba(0,212,255,0.25);
    `;
    document.body.appendChild(el);
  }
  if (targetBear >= 0 && userHead >= 0) {
    const rel = (targetBear - userHead + 360) % 360;
    el.style.transform = `rotate(${rel}deg)`;
    el.innerHTML = "↑";
    el.style.color = "#00d4ff";
  } else if (targetBear >= 0) {
    el.innerHTML = "↑";
    el.style.color = "#ffb800";
    el.style.transform = "none";
  }
}

/* ------------------------------------------------------------------ */
/*  PROGRESS                                                           */
/* ------------------------------------------------------------------ */

function updateProgress(step) {
  const pct = totalSteps > 0 ? Math.round((step/totalSteps)*100) : 0;
  document.getElementById("progress-fill").style.width = pct + "%";
  document.getElementById("step-counter").innerText    = step + " / " + totalSteps;
}

/* ------------------------------------------------------------------ */
/*  ARRIVED                                                            */
/* ------------------------------------------------------------------ */

function showArrived() {
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  drawRoute(routeNodeIds, routeNodeIds.length - 1);
  document.getElementById("instruction-banner").classList.remove("show");
  document.getElementById("stop-wrap").style.display  = "none";
  document.getElementById("arrived-card").style.display = "block";
  document.getElementById("arrived-box").style.display  = "block";
  document.getElementById("arrived-name").innerText   = "You have reached " + destName;
  document.getElementById("progress-fill").style.width = "100%";
  setGpsStatus("active","Arrived at destination.");
  speak("You have arrived at " + destName + ". Navigation complete.");
}

/* ------------------------------------------------------------------ */
/*  STOP NAVIGATION                                                    */
/* ------------------------------------------------------------------ */

function stopNavigation() {
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  session_id = null; lastSpokenInstruction = ""; userHeading = -1;
  compassHeading = -1; lastLat = null; lastLng = null;
  lastStepSpoken = -1; preWarnSpoken = new Set(); continueSpokenAt = -1;
  routeNodeIds = [];

  const bo = document.getElementById("bearing-overlay");
  if (bo) bo.remove();

  if (routeRemaining) { map.removeLayer(routeRemaining); routeRemaining = null; }
  if (routeCompleted) { map.removeLayer(routeCompleted); routeCompleted = null; }
  if (arrowMarker)    { map.removeLayer(arrowMarker);    arrowMarker = null; }
  waypointMarkers.forEach(m => map.removeLayer(m)); waypointMarkers = [];

  // Restore named dots
  Object.entries(CAMPUS_NODES).forEach(([id, node]) => {
    const dot = L.divIcon({ className:"", html:`<div class="waypoint-dot" style="opacity:0.6"></div>`, iconSize:[12,12], iconAnchor:[6,6] });
    L.marker([node.lat, node.lng], {icon:dot}).bindPopup(`<b>${node.name}</b>`).addTo(map);
  });

  document.getElementById("map").classList.remove("nav-active");
  map.invalidateSize();
  document.getElementById("instruction-banner").classList.remove("show");
  document.getElementById("stop-wrap").style.display         = "none";
  document.getElementById("arrived-card").style.display      = "none";
  document.getElementById("setup-card").style.display        = "block";
  document.getElementById("start-btn").disabled              = true;
  document.getElementById("start-select").value              = "";
  document.getElementById("dest-select").value               = "";
  document.getElementById("start-select").classList.remove("voice-set");
  document.getElementById("dest-select").classList.remove("voice-set");
  document.getElementById("gps-locate-btn").innerText        = "📍 Use My Current Location";
  document.getElementById("gps-locate-btn").disabled         = false;
  voiceFlowActive = false;
  setVoiceFlowVisible(false);
  setGpsStatus("waiting","Navigation stopped.");
  speak("Navigation stopped.");
  map.setView([11.36358, 79.22873], 16);
  document.getElementById("recenter-btn").classList.remove("show");
  userCentered = true;
}

/* ------------------------------------------------------------------ */
/*  GPS ERROR                                                          */
/* ------------------------------------------------------------------ */

function gpsError(error) {
  const msgs = {1:"Location permission denied. Allow it in settings.",2:"GPS unavailable. Move outdoors.",3:"GPS timed out. Move to open area."};
  const msg = msgs[error.code] || "Unknown GPS error.";
  setGpsStatus("error", msg); speak(msg);
}

/* ================================================================== */
/*  QR CODE SCANNER                                                    */
/* ================================================================== */

let qrStream    = null;
let qrAnimFrame = null;
let qrActive    = false;
let qrDetector  = null;
let qrGuideIdx  = 0;
let qrLastGuide = 0;
let qrScanCount = 0;

let _qrLastSpoken = "";
function speakOnceQR(msg) {
  if (msg === _qrLastSpoken) return;
  _qrLastSpoken = msg;
  speak(msg);
}

function setQRStatus(status, hint) {
  const s = document.getElementById("qr-status");
  const h = document.getElementById("qr-hint");
  if (s) s.textContent = status;
  if (h) h.textContent = hint;
}

const QR_GUIDES = [
  "Move the phone closer to the QR code.",
  "Move the phone to the left.",
  "Move the phone to the right.",
  "Move the phone up.",
  "Move the phone down.",
  "Try tilting the camera slightly.",
  "Move the phone back a little.",
  "Make sure the QR code is well lit.",
];

async function openQRScanner() {
  const overlay = document.getElementById("qr-overlay");
  overlay.classList.add("show");
  qrActive    = true;
  qrGuideIdx  = 0;
  qrLastGuide = Date.now();
  qrScanCount = 0;

  setQRStatus("📷 Starting camera...", "Please allow camera access");

  try {
    qrStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width:{ideal:1280}, height:{ideal:720} }
    });
  } catch(e1) {
    try {
      qrStream = await navigator.mediaDevices.getUserMedia({ video: true });
    } catch(e2) {
      setQRStatus("❌ Camera access denied", "Go to browser settings → allow camera → try again");
      speak("Camera access denied. Please allow camera permission in your browser settings and try again.");
      return;
    }
  }

  const video = document.getElementById("qr-video");
  video.srcObject = qrStream;
  video.setAttribute("playsinline", "true");
  video.setAttribute("autoplay", "true");
  video.muted = true;

  const playVideo = async () => { try { await video.play(); } catch(e) {} };

  await new Promise((resolve) => {
    let resolved = false;
    const done = () => { if (!resolved) { resolved = true; resolve(); } };
    video.onloadedmetadata = () => { playVideo(); };
    video.oncanplay = done;
    video.onplaying = done;
    playVideo();
    setTimeout(done, 2500);
  });

  if (!video.videoWidth) { await playVideo(); await new Promise(r => setTimeout(r, 500)); }

  setQRStatus("📷 Camera active — looking for QR code", "Point camera at the QR code");
  speak("Camera ready. Point your camera at the QR code.");
  document.getElementById("qr-indicator-bar").style.width = "0%";

  let method = "jsQR";
  if (typeof BarcodeDetector !== "undefined") {
    try {
      const formats = await Promise.race([
        BarcodeDetector.getSupportedFormats(),
        new Promise(r => setTimeout(() => r([]), 1000))
      ]);
      if (formats.includes("qr_code")) {
        qrDetector = new BarcodeDetector({ formats: ["qr_code"] });
        method = "BarcodeDetector";
      }
    } catch(e) {}
  }

  if (method === "BarcodeDetector") {
    qrLoopDetector();
  } else if (typeof jsQR !== "undefined") {
    qrAnimFrame = requestAnimationFrame(qrLoopJsQR);
  } else {
    if (typeof BarcodeDetector !== "undefined") {
      try {
        qrDetector = new BarcodeDetector({ formats: ["qr_code"] });
        qrLoopDetector();
      } catch(e) {
        setQRStatus("❌ QR scanner unavailable", "Please use Chrome on Android");
        speak("QR scanning not supported. Please use Google Chrome.");
      }
    } else {
      setQRStatus("❌ QR scanner unavailable", "Please use Chrome on Android");
      speak("QR scanning not supported on this browser. Please use Google Chrome.");
    }
  }
}

async function qrLoopDetector() {
  if (!qrActive) return;
  const video = document.getElementById("qr-video");
  try {
    const barcodes = await qrDetector.detect(video);
    qrScanCount++;
    if (barcodes.length > 0) { qrHandleResult(barcodes[0].rawValue, null, video); return; }
  } catch(e) {}
  const now = Date.now();
  if (now - qrLastGuide > 5000) {
    qrLastGuide = now;
    const msg = QR_GUIDES[qrGuideIdx % QR_GUIDES.length];
    qrGuideIdx++;
    setQRStatus("📷 Scanning...", msg);
    speakOnceQR(msg);
  }
  setTimeout(qrLoopDetector, 200);
}

function qrLoopJsQR(ts) {
  if (!qrActive) return;
  const video  = document.getElementById("qr-video");
  const canvas = document.getElementById("qr-canvas");
  if (video.videoWidth && video.videoHeight) {
    canvas.width  = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0);
    qrScanCount++;
    try {
      const img  = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
      if (code && code.data) { qrHandleResult(code.data, code.location, video); return; }
    } catch(e) { setQRStatus("jsQR error: " + e.message, ""); }
  }
  const now = Date.now();
  if (now - qrLastGuide > 5000) {
    qrLastGuide = now;
    const msg = QR_GUIDES[qrGuideIdx % QR_GUIDES.length];
    qrGuideIdx++;
    setQRStatus("📷 Scanning...", msg);
    speakOnceQR(msg);
  }
  qrAnimFrame = requestAnimationFrame(qrLoopJsQR);
}

async function qrHandleResult(data, location, video) {
  qrActive = false;
  if (qrAnimFrame) { cancelAnimationFrame(qrAnimFrame); qrAnimFrame = null; }
  document.getElementById("qr-indicator-bar").style.width = "100%";
  setQRStatus("✅ Scanned: " + data, "");
  speak("QR code scanned. " + data);
  await new Promise(r => setTimeout(r, 600));
  closeQRScanner();
  await matchQRToLocation(data.trim());
}

function closeQRScanner() {
  qrActive = false;
  if (qrAnimFrame) { cancelAnimationFrame(qrAnimFrame); qrAnimFrame = null; }
  if (qrStream)    { qrStream.getTracks().forEach(t => t.stop()); qrStream = null; }
  document.getElementById("qr-overlay").classList.remove("show");
  document.getElementById("qr-indicator-bar").style.width = "0%";
}

async function matchQRToLocation(data) {
  try {
    const res  = await fetch("/locations");
    const locs = await res.json();
    const low  = data.toLowerCase();
    let matched = null;
    for (const loc of locs) {
      if (loc.id === data || loc.name.toLowerCase() === low ||
          loc.name.toLowerCase().includes(low)) {
        matched = loc; break;
      }
    }
    if (matched) {
      speak("You are at " + matched.name + ". Setting as your starting location.");
      const sel = document.getElementById("start-select");
      sel.value = matched.id;
      sel.classList.add("voice-set");
      document.getElementById("start-btn").disabled = !document.getElementById("dest-select").value;
      setGpsStatus("active", "📷 Location: " + matched.name);
      await new Promise(r => setTimeout(r, 2800));
      speak("Where would you like to go? Select a destination or tap the mic.");
    } else {
      speak("QR code read as: " + data + ". Location not found in facility map.");
      setGpsStatus("error", "Not found: " + data);
    }
  } catch(e) {
    speak("Could not connect to server. Please try again.");
  }
}
