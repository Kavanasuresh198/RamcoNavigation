from flask import Flask, request, jsonify, send_from_directory
import json
import networkx as nx
import uuid
import time
import threading
from math import radians, sin, cos, sqrt, atan2, degrees
import os

app = Flask(__name__)

# ─────────────────────────────────────────────
# Math Helpers
# ─────────────────────────────────────────────

def haversine(lat1, lon1, lat2, lon2):
    R = 6371000
    dlat = radians(lat2 - lat1)
    dlon = radians(lon2 - lon1)
    a = sin(dlat/2)**2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlon/2)**2
    return R * 2 * atan2(sqrt(a), sqrt(1 - a))

def bearing(lat1, lon1, lat2, lon2):
    lat1, lat2 = radians(lat1), radians(lat2)
    dlon = radians(lon2 - lon1)
    x = sin(dlon) * cos(lat2)
    y = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(dlon)
    return (degrees(atan2(x, y)) + 360) % 360

# ─────────────────────────────────────────────
# Load Campus Map
# ─────────────────────────────────────────────

_BASE = os.path.dirname(os.path.abspath(__file__))

with open(os.path.join(_BASE, "campus.json"), "r") as f:
    campus_data = json.load(f)

G = nx.DiGraph()
graph_nodes = set()

for start, dests in campus_data["paths"].items():
    s = start.strip()
    for end, waypoints in dests.items():
        e = end.strip()
        sloc = campus_data["locations"].get(s, {})
        eloc = campus_data["locations"].get(e, {})
        if waypoints and len(waypoints) >= 2:
            dist = sum(
                haversine(waypoints[i][0], waypoints[i][1],
                          waypoints[i+1][0], waypoints[i+1][1])
                for i in range(len(waypoints) - 1)
            )
        else:
            dist = haversine(
                sloc.get("lat", 0), sloc.get("lng", 0),
                eloc.get("lat", 0), eloc.get("lng", 0)
            )
        G.add_edge(s, e, waypoints=waypoints, weight=dist)
        graph_nodes.add(s)
        graph_nodes.add(e)

print(f"[INIT] Graph loaded: {len(graph_nodes)} nodes, {len(G.edges())} edges")

# ─────────────────────────────────────────────
# Session Management
# ─────────────────────────────────────────────

active_users = {}
session_lock = threading.Lock()

def cleanup_sessions():
    while True:
        time.sleep(600)
        cutoff = time.time() - 7200
        with session_lock:
            stale = [sid for sid, u in active_users.items() if u["last_active"] < cutoff]
            for sid in stale:
                del active_users[sid]

threading.Thread(target=cleanup_sessions, daemon=True).start()

# ─────────────────────────────────────────────
# Navigation Engine
# ─────────────────────────────────────────────

def relative_direction(user_heading, target_bearing):
    diff = (target_bearing - user_heading + 360) % 360
    if diff < 20 or diff > 340:        return "straight"
    elif 20  <= diff < 50:             return "slight right"
    elif 50  <= diff < 130:            return "right"
    elif 130 <= diff <= 180:           return "sharp right"
    elif 180 < diff <= 230:            return "sharp left"
    elif 230 < diff < 310:             return "left"
    else:                              return "slight left"

def cardinal_direction(bear):
    dirs = ["north","north-east","east","south-east",
            "south","south-west","west","north-west"]
    return dirs[int((bear + 22.5) / 45) % 8]

def smart_distance(meters):
    m = int(round(meters))
    if m < 10:          return "a few steps"
    elif m < 25:        return f"{m} meters"
    elif m < 100:       return f"{round(m/5)*5} meters"
    elif m < 500:       return f"{round(m/10)*10} meters"
    else:               return f"{round(m/50)*50} meters"

_TURN_VERBS = {
    "straight":     ("Continue straight",      "Continue straight"),
    "slight right": ("Keep slightly right",    "In {dist}, keep slightly right"),
    "right":        ("Turn right",             "In {dist}, turn right"),
    "sharp right":  ("Turn sharp right",       "In {dist}, turn sharp right"),
    "slight left":  ("Keep slightly left",     "In {dist}, keep slightly left"),
    "left":         ("Turn left",              "In {dist}, turn left"),
    "sharp left":   ("Turn sharp left",        "In {dist}, turn sharp left"),
}

def build_instruction(user_heading, road_bear, next_name,
                       distance_m, is_dest=False, prev_bear=None,
                       announce_type="current"):
    dist_str  = smart_distance(distance_m)
    dest_word = "your destination" if is_dest else next_name

    if user_heading < 0:
        card = cardinal_direction(road_bear)
        if announce_type == "upcoming":
            return f"In {dist_str}, head {card} towards {dest_word}."
        return f"Head {card} for {dist_str} towards {dest_word}."

    direction = relative_direction(user_heading, road_bear)
    imm, pre  = _TURN_VERBS[direction]

    if announce_type == "upcoming":
        return pre.replace("{dist}", dist_str) + f" towards {dest_word}."

    if announce_type == "continue" or direction == "straight":
        return f"Continue for {dist_str}."

    if is_dest:
        return f"{imm}. Your destination, {next_name}, will be on your {'right' if 'right' in direction else 'left' if 'left' in direction else 'ahead'}."
    return f"{imm} and continue for {dist_str} towards {dest_word}."

# ─────────────────────────────────────────────
# API Endpoints
# ─────────────────────────────────────────────

@app.route("/locations", methods=["GET"])
def get_locations():
    locs = []
    for loc_id, loc in campus_data["locations"].items():
        cid = loc_id.strip()
        if not cid.startswith("loc_"):
            continue
        if cid not in graph_nodes or "lat" not in loc:
            continue
        locs.append({"id": cid, "name": loc["name"].strip()})
    locs.sort(key=lambda x: x["name"])
    return jsonify(locs)

@app.route("/nearest_location", methods=["POST"])
def nearest_location():
    data = request.json
    lat, lng = data["lat"], data["lng"]
    best_dist, best_id, best_name = float("inf"), None, None
    for loc_id, loc in campus_data["locations"].items():
        cid = loc_id.strip()
        if cid not in graph_nodes or "lat" not in loc:
            continue
        d = haversine(lat, lng, loc["lat"], loc["lng"])
        if d < best_dist:
            best_dist, best_id, best_name = d, cid, loc["name"].strip()
    if best_id:
        return jsonify({"location_id": best_id, "name": best_name, "distance_m": round(best_dist, 1)})
    return jsonify({"error": "Could not determine your location."})

@app.route("/start_navigation", methods=["POST"])
def start_navigation():
    data  = request.json
    start = data["start"].strip()
    dest  = data["destination"].strip()
    print(f"[NAV] {start} → {dest}")
    try:
        path = list(nx.shortest_path(G, start, dest, weight="weight"))
    except nx.NetworkXNoPath:
        return jsonify({"error": "No path found between these locations."})
    except nx.NodeNotFound as ex:
        return jsonify({"error": f"Location not found: {str(ex)}"})

    road_geometry = []
    for i in range(len(path) - 1):
        edge_data = G.get_edge_data(path[i], path[i+1]) or {}
        wps = edge_data.get("waypoints", [])
        if not wps:
            sloc = campus_data["locations"][path[i]]
            eloc = campus_data["locations"][path[i+1]]
            wps = [[sloc["lat"], sloc["lng"]], [eloc["lat"], eloc["lng"]]]
        road_geometry.append(wps)

    flat_wps = []
    for seg_idx, (seg_wps, (n_from, n_to)) in enumerate(
            zip(road_geometry, zip(path[:-1], path[1:]))):
        is_last_seg = (seg_idx == len(road_geometry) - 1)
        node_name   = campus_data["locations"].get(n_to, {}).get("name", n_to)
        for j in range(len(seg_wps) - 1):
            wp      = seg_wps[j]
            wp_next = seg_wps[j + 1]
            bear    = bearing(wp[0], wp[1], wp_next[0], wp_next[1])
            is_turn    = False
            turn_angle = 0.0
            if len(flat_wps) > 0:
                prev_bear  = flat_wps[-1]["bearing"]
                turn_angle = (bear - prev_bear + 360) % 360
                if turn_angle > 180: turn_angle -= 360
                is_turn = abs(turn_angle) > 25
            flat_wps.append({
                "lat":            wp[0],
                "lng":            wp[1],
                "bearing":        bear,
                "is_turn":        is_turn,
                "turn_angle":     round(turn_angle, 1),
                "node_idx":       seg_idx,
                "next_node_name": node_name,
                "is_dest_node":   is_last_seg and (j == len(seg_wps) - 2),
            })

    dest_loc = campus_data["locations"][path[-1]]
    flat_wps.append({
        "lat":            dest_loc["lat"],
        "lng":            dest_loc["lng"],
        "bearing":        flat_wps[-1]["bearing"] if flat_wps else 0,
        "is_turn":        False,
        "turn_angle":     0,
        "node_idx":       len(path) - 1,
        "next_node_name": dest_loc["name"].strip(),
        "is_dest_node":   True,
    })

    sid = str(uuid.uuid4())
    with session_lock:
        active_users[sid] = {
            "route":          path,
            "step":           0,
            "wp_idx":         0,
            "flat_wps":       flat_wps,
            "last_active":    time.time(),
            "last_step_time": 0,
        }

    return jsonify({
        "session_id":    sid,
        "route":         path,
        "total_steps":   len(path) - 1,
        "road_geometry": road_geometry,
    })

@app.route("/update_location", methods=["POST"])
def update_location():
    data         = request.json
    sid          = data["session_id"]
    lat, lng     = data["lat"], data["lng"]
    user_heading = data.get("heading", -1)
    accuracy_m   = data.get("accuracy", 999)

    with session_lock:
        user = active_users.get(sid)
        if not user:
            return jsonify({"error": "Invalid or expired session."})
        flat_wps = user["flat_wps"]
        wp_idx   = user["wp_idx"]
        step     = user["step"]
        route    = user["route"]
        user["last_active"] = time.time()

        sm_lat = user.get("sm_lat", lat)
        sm_lng = user.get("sm_lng", lng)
        alpha = max(0.3, min(0.7, 15.0 / max(accuracy_m, 1)))
        sm_lat = alpha * lat + (1 - alpha) * sm_lat
        sm_lng = alpha * lng + (1 - alpha) * sm_lng
        user["sm_lat"] = sm_lat
        user["sm_lng"] = sm_lng

    slat, slng = sm_lat, sm_lng

    if step >= len(route) - 1:
        return jsonify({"instruction": "Navigation complete.", "step": step})

    LOOKAHEAD   = 8
    ARRIVE_DIST = 14

    while wp_idx < len(flat_wps) - 1:
        wp = flat_wps[wp_idx]
        if haversine(slat, slng, wp["lat"], wp["lng"]) < ARRIVE_DIST:
            wp_idx += 1
        else:
            break

    with session_lock:
        u = active_users.get(sid)
        if u:
            u["wp_idx"] = wp_idx

    wp        = flat_wps[wp_idx]
    dist_wp   = haversine(slat, slng, wp["lat"], wp["lng"])
    road_bear = wp["bearing"]

    final_loc    = campus_data["locations"][route[-1]]
    dist_to_dest = haversine(slat, slng, final_loc["lat"], final_loc["lng"])
    arrived      = dist_to_dest < 15

    new_step = wp["node_idx"]
    if new_step != step:
        with session_lock:
            u = active_users.get(sid)
            if u and time.time() - u.get("last_step_time", 0) > 4:
                u["step"] = new_step
                u["last_step_time"] = time.time()
                step = new_step

    next_node_loc = campus_data["locations"][route[min(step + 1, len(route)-1)]]
    dist_to_node  = haversine(slat, slng, next_node_loc["lat"], next_node_loc["lng"])
    next_name     = wp["next_node_name"]
    is_dest       = wp.get("is_dest_node", False) or (step >= len(route) - 2)

    upcoming_turn = None
    upcoming_dist = None
    for look in range(wp_idx + 1, min(wp_idx + LOOKAHEAD, len(flat_wps))):
        candidate = flat_wps[look]
        if candidate["is_turn"] and abs(candidate["turn_angle"]) > 35:
            d = haversine(slat, slng, candidate["lat"], candidate["lng"])
            if 15 < d < 80:
                upcoming_turn = candidate
                upcoming_dist = d
                break

    if wp["is_turn"] and dist_wp < 20:
        ann_type = "current"
    elif upcoming_turn and upcoming_dist:
        ann_type = "upcoming"
        road_bear = upcoming_turn["bearing"]
        next_name = upcoming_turn["next_node_name"]
        dist_to_node = upcoming_dist
        is_dest = upcoming_turn.get("is_dest_node", False)
    else:
        ann_type = "continue"

    instruction = build_instruction(
        user_heading, road_bear, next_name,
        dist_to_node, is_dest=is_dest,
        announce_type=ann_type
    )

    return jsonify({
        "instruction":    instruction,
        "distance":       round(dist_to_node, 1),
        "step":           step,
        "arrived":        arrived,
        "target_bearing": round(road_bear, 1),
        "next_location":  next_name,
        "announce_type":  ann_type,
        "accuracy":       round(accuracy_m, 1),
    })

# ─────────────────────────────────────────────
# Static Files
# ─────────────────────────────────────────────

@app.route("/")
def home():   return send_from_directory(_BASE, "index.html")

@app.route("/script.js")
def script(): return send_from_directory(_BASE, "script.js")

@app.route("/style.css")
def style():  return send_from_directory(_BASE, "style.css")

@app.route("/debug", methods=["GET"])
def debug():
    return jsonify({
        "node_count": len(graph_nodes),
        "edge_count": len(G.edges()),
        "nodes":      sorted(graph_nodes)
    })

if __name__ == "__main__":
    app.run(debug=True)
