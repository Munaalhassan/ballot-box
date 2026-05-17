from fastapi import FastAPI, HTTPException, Request, Depends, status, UploadFile, File
from fastapi.staticfiles import StaticFiles
from fastapi.responses import HTMLResponse, JSONResponse, Response
from pydantic import BaseModel
import sqlite3
import hashlib
import secrets
import time
import datetime
from collections import defaultdict
from typing import Optional, List, Dict, Any

app = FastAPI(title="BallotBox Secure API")

DB_FILE = "ballotbox.db"

def init_db():
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    
    # Voter IDs authorized by admin
    c.execute('''CREATE TABLE IF NOT EXISTS voter_ids (
        id TEXT PRIMARY KEY,
        status TEXT DEFAULT "available",
        registered_name TEXT,
        created_at TEXT
    )''')
    
    # Registered accounts (Voters and Admin)
    c.execute('''CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username_or_voter_id TEXT UNIQUE,
        name TEXT,
        password_hash TEXT,
        salt TEXT,
        role TEXT,
        registered_at TEXT,
        failed_attempts INTEGER DEFAULT 0,
        locked_until REAL DEFAULT 0
    )''')
    
    # Active sessions
    c.execute('''CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT,
        created_at REAL
    )''')
    
    # Elections
    c.execute('''CREATE TABLE IF NOT EXISTS elections (
        id TEXT PRIMARY KEY,
        title TEXT,
        description TEXT,
        status TEXT,
        created_at TEXT,
        ends_at TEXT
    )''')
    
    # Candidates
    c.execute('''CREATE TABLE IF NOT EXISTS candidates (
        id TEXT PRIMARY KEY,
        election_id TEXT,
        name TEXT,
        position TEXT,
        bio TEXT,
        FOREIGN KEY(election_id) REFERENCES elections(id)
    )''')
    
    # Votes (Notice the UNIQUE constraint to prevent double voting!)
    c.execute('''CREATE TABLE IF NOT EXISTS votes (
        id TEXT PRIMARY KEY,
        election_id TEXT,
        candidate_id TEXT,
        voter_id TEXT,
        timestamp TEXT,
        UNIQUE(election_id, voter_id),
        FOREIGN KEY(election_id) REFERENCES elections(id),
        FOREIGN KEY(candidate_id) REFERENCES candidates(id)
    )''')
    
    # Position Priorities (for sequential voting)
    c.execute('''CREATE TABLE IF NOT EXISTS position_priorities (
        election_id TEXT,
        position TEXT,
        priority INTEGER,
        UNIQUE(election_id, position)
    )''')
    
    # Audit Logs
    c.execute('''CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT,
        type TEXT,
        message TEXT
    )''')
    
    # Create default admin if not exists
    c.execute("SELECT * FROM users WHERE role='admin'")
    if not c.fetchone():
        salt = secrets.token_hex(16)
        pwd_hash = hash_password("admin123", salt)
        c.execute("""
            INSERT INTO users (id, username_or_voter_id, name, password_hash, salt, role, registered_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, ("admin", "admin", "Administrator", pwd_hash, salt, "admin", datetime.datetime.now().isoformat()))
        c.execute("INSERT INTO audit_log (timestamp, type, message) VALUES (?, ?, ?)", 
                  (datetime.datetime.now().isoformat(), "system", "Default admin account created"))
        
    # Migrations: Add new columns if table already existed without them
    try:
        c.execute("ALTER TABLE users ADD COLUMN failed_attempts INTEGER DEFAULT 0")
        c.execute("ALTER TABLE users ADD COLUMN locked_until REAL DEFAULT 0")
    except sqlite3.OperationalError:
        pass # Columns already exist

    try:
        c.execute("ALTER TABLE elections ADD COLUMN ends_at TEXT")
    except sqlite3.OperationalError:
        pass # Column already exists

    conn.commit()
    conn.close()

def hash_password(password: str, salt: str) -> str:
    # Strong slow hashing (PBKDF2)
    return hashlib.pbkdf2_hmac(
        'sha256', 
        password.encode('utf-8'), 
        salt.encode('utf-8'), 
        100000
    ).hex()

def add_audit(type_str: str, message: str, ip: str = "Unknown"):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    msg_with_ip = f"{message} [IP: {ip}]"
    c.execute("INSERT INTO audit_log (timestamp, type, message) VALUES (?, ?, ?)", 
              (datetime.datetime.now().isoformat(), type_str, msg_with_ip))
    conn.commit()
    conn.close()

# ─── Rate Limiting ───
RATE_LIMITS = defaultdict(list) # ip -> [timestamps]

def check_rate_limit(ip: str, limit: int = 60, window: int = 60):
    now = time.time()
    RATE_LIMITS[ip] = [t for t in RATE_LIMITS[ip] if now - t < window]
    if len(RATE_LIMITS[ip]) >= limit:
        return False
    RATE_LIMITS[ip].append(now)
    return True

# ─── Pydantic Models ───
class LoginReq(BaseModel):
    username: str
    password: str

class RegisterReq(BaseModel):
    voter_id: str
    name: str
    password: str

class VoteReq(BaseModel):
    election_id: str
    candidate_id: str

class ElectionReq(BaseModel):
    title: str
    description: str

class CandidateReq(BaseModel):
    election_id: str
    name: str
    position: str
    bio: str

class VoterIdReq(BaseModel):
    id: str

class BulkReq(BaseModel):
    prefix: str
    count: int
    start: int

# ─── Dependencies ───
def get_user_from_token(request: Request):
    auth_header = request.headers.get("Authorization")
    if not auth_header or not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid token")
    
    token = auth_header.split(" ")[1]
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    c.execute("SELECT u.* FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token = ?", (token,))
    user = c.fetchone()
    conn.close()
    
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
        
    return dict(user)

def require_admin(user: dict = Depends(get_user_from_token)):
    if user['role'] != 'admin':
        raise HTTPException(status_code=403, detail="Admin privileges required")
    return user

def require_voter(user: dict = Depends(get_user_from_token)):
    if user['role'] != 'voter':
        raise HTTPException(status_code=403, detail="Voter privileges required")
    return user

def require_auth(user: dict = Depends(get_user_from_token)):
    return user

init_db()

# ─── API Routes ───

@app.post("/api/auth/register")
def register(req: RegisterReq):
    voter_id = req.voter_id.upper().strip()
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    
    # Verify voter ID exists and is available
    c.execute("SELECT * FROM voter_ids WHERE id = ?", (voter_id,))
    vid = c.fetchone()
    if not vid:
        conn.close()
        raise HTTPException(status_code=400, detail="Voter ID not recognized")
    if vid['status'] == 'used':
        conn.close()
        raise HTTPException(status_code=400, detail="Voter ID already registered")
        
    salt = secrets.token_hex(16)
    pwd_hash = hash_password(req.password, salt)
    
    user_id = 'V' + str(int(time.time() * 1000))
    c.execute("""
        INSERT INTO users (id, username_or_voter_id, name, password_hash, salt, role, registered_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (user_id, voter_id, req.name, pwd_hash, salt, 'voter', datetime.datetime.now().isoformat()))
    
    c.execute("UPDATE voter_ids SET status = 'used', registered_name = ? WHERE id = ?", (req.name, voter_id))
    
    conn.commit()
    conn.close()
    
    add_audit("auth", f"New voter registered: {req.name} ({voter_id})")
    return {"message": "Registration successful"}

@app.post("/api/auth/login")
def login(req: LoginReq, request: Request):
    ip = request.client.host
    if not check_rate_limit(ip, limit=10, window=60): # Max 10 login attempts per min per IP
        raise HTTPException(status_code=429, detail="Too many attempts. Please wait a minute.")

    username = req.username.strip()
    if username.lower() != "admin":
        username = username.upper()
        
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    
    c.execute("SELECT * FROM users WHERE username_or_voter_id = ?", (username,))
    user = c.fetchone()
    
    if not user:
        conn.close()
        add_audit("auth", f"Attempt for non-existent user: {username}", ip)
        raise HTTPException(status_code=401, detail="Invalid credentials")
        
    # Check Lockout
    now_ts = time.time()
    if user['locked_until'] and now_ts < user['locked_until']:
        conn.close()
        mins_left = int((user['locked_until'] - now_ts) / 60) + 1
        add_audit("security", f"Attempt on locked account: {username}", ip)
        raise HTTPException(status_code=403, detail=f"Account locked. Try again in {mins_left} minutes.")

    # Check password
    if hash_password(req.password, user['salt']) != user['password_hash']:
        new_attempts = user['failed_attempts'] + 1
        lockout = 0
        if new_attempts >= 5:
            lockout = now_ts + (15 * 60) # 15 mins
            new_attempts = 0 # Reset for after lockout
            detail = "Too many failed attempts. Account locked for 15 minutes."
            status_code = 403
        else:
            detail = f"Invalid credentials. {5 - new_attempts} attempts remaining."
            status_code = 401
            
        c.execute("UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?", 
                 (new_attempts, lockout, user['id']))
        conn.commit()
        conn.close()
        add_audit("auth", f"Failed login for {username}", ip)
        raise HTTPException(status_code=status_code, detail=detail)
        
    # Success: Reset attempts and lockout
    c.execute("UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE id = ?", (user['id'],))
    
    # Generate session token
    token = secrets.token_hex(32)
    c.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", 
             (token, user['id'], time.time()))
    conn.commit()
    conn.close()
    
    add_audit("auth", f"User {username} logged in", ip)
    return {
        "token": token, 
        "user": {
            "id": user['id'], 
            "name": user['name'], 
            "voterId": user['username_or_voter_id'], 
            "role": user['role']
        }
    }

@app.post("/api/auth/logout")
def logout(user: dict = Depends(get_user_from_token), request: Request = None):
    auth_header = request.headers.get("Authorization")
    token = auth_header.split(" ")[1]
    
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute("DELETE FROM sessions WHERE token = ?", (token,))
    conn.commit()
    conn.close()
    
    add_audit("auth", f"User logged out")
    return {"message": "Logged out"}

# ─── Public/Voter Routes ───
@app.get("/api/elections")
def get_elections():
    # Publicly accessible list of elections
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    c.execute("SELECT * FROM elections ORDER BY created_at DESC")
    results = [dict(row) for row in c.fetchall()]
    conn.close()
    return results

@app.get("/api/candidates")
def get_candidates(election_id: Optional[str] = None):
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    if election_id:
        c.execute("SELECT * FROM candidates WHERE election_id = ?", (election_id,))
    else:
        c.execute("SELECT * FROM candidates")
    results = [dict(row) for row in c.fetchall()]
    conn.close()
    return results

@app.get("/api/results/{eid}")
def get_results(eid: str, user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute("SELECT * FROM candidates WHERE election_id = ? ORDER BY votes DESC", (eid,))
    rows = c.fetchall()
    conn.close()
    return [dict(r) for r in rows]

@app.get("/api/voter/active_election")
def get_voter_active_status(user: dict = Depends(require_auth)):
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    
    # 1. Find active election
    c.execute("SELECT * FROM elections WHERE status='active' LIMIT 1")
    election = c.fetchone()
    
    if not election:
        conn.close()
        return {"active": False, "message": "No active elections at the moment."}
    
    # 2. Check if user already voted in this election
    c.execute("SELECT 1 FROM votes WHERE election_id = ? AND voter_id = ?", (election['id'], user['id']))
    already_voted = c.fetchone() is not None
    
    # 3. Get ordered categories (positions)
    c.execute('''
        SELECT p.position, COALESCE(pr.priority, 999) as priority
        FROM (SELECT DISTINCT position FROM candidates WHERE election_id = ?) p
        LEFT JOIN position_priorities pr ON pr.position = p.position AND pr.election_id = ?
        ORDER BY priority ASC, p.position ASC
    ''', (election['id'], election['id']))
    positions = [r['position'] for r in c.fetchall()]
    
    # 4. Get all candidates for the election
    c.execute("SELECT id, name, position, bio FROM candidates WHERE election_id = ?", (election['id'],))
    candidates = [dict(r) for r in c.fetchall()]
    
    conn.close()
    return {
        "active": True,
        "already_voted": already_voted,
        "election": dict(election),
        "positions": positions,
        "candidates": candidates
    }

@app.get("/api/stats/public")
def get_public_stats(user: dict = Depends(require_auth)): # Requires login but doesn't show details
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    # Mask actual counts for voters if needed, here we just return summary counts
    c.execute("SELECT COUNT(*) FROM elections")
    elections = c.fetchone()[0]
    c.execute("SELECT COUNT(*) FROM votes")
    votes = c.fetchone()[0]
    c.execute("SELECT COUNT(*) FROM voter_ids")
    voters = c.fetchone()[0]
    conn.close()
    return {"total_elections": elections, "total_votes": votes, "total_voters": voters}

@app.post("/api/vote")
def cast_vote(req: VoteReq, user: dict = Depends(require_voter)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    
    # Ensure election is active
    c.execute("SELECT status FROM elections WHERE id = ?", (req.election_id,))
    el = c.fetchone()
    if not el or el[0] != 'active':
        conn.close()
        raise HTTPException(status_code=400, detail="Election is not active")
        
    vote_id = 'VOTE' + str(int(time.time() * 1000))
    try:
        # DB level UNIQUE constraint (election_id, voter_id) prevents double votes structurally!
        c.execute("""
            INSERT INTO votes (id, election_id, candidate_id, voter_id, timestamp)
            VALUES (?, ?, ?, ?, ?)
        """, (vote_id, req.election_id, req.candidate_id, user['username_or_voter_id'], datetime.datetime.now().isoformat()))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.close()
        add_audit("security", f"Attempted double-vote by {user['username_or_voter_id']} in {req.election_id}")
        raise HTTPException(status_code=400, detail="You have already voted in this election")
    finally:
        conn.close()
        
    add_audit("vote", f"Vote cast in {req.election_id} by {user['username_or_voter_id']}")
    return {"message": "Vote recorded securely"}

@app.get("/api/results")
def get_results():
    # Returns public results summary securely (just counts)
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    # Simple aggregates per candidate
    c.execute("""
        SELECT election_id, candidate_id, COUNT(*) as vote_count 
        FROM votes 
        GROUP BY election_id, candidate_id
    """)
    rows = c.fetchall()
    conn.close()
    
    results = []
    for r in rows:
        results.append({"election_id": r[0], "candidate_id": r[1], "voteCount": r[2]})
    return results

@app.get("/api/voter-status")
def get_voter_status(election_id: str, user: dict = Depends(get_user_from_token)):
    if user['role'] != 'voter':
        return {"hasVoted": False}
        
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute("SELECT 1 FROM votes WHERE election_id = ? AND voter_id = ?", 
              (election_id, user['username_or_voter_id']))
    has_voted = c.fetchone() is not None
    conn.close()
    return {"hasVoted": has_voted}

# ─── Admin Routes ───
@app.get("/api/admin/overview")
def get_admin_overview(user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    
    stats = {}
    c.execute("SELECT COUNT(*) FROM voter_ids")
    stats['total_voters'] = c.fetchone()[0]
    
    c.execute("SELECT COUNT(*) FROM elections")
    stats['total_elections'] = c.fetchone()[0]
    
    c.execute("SELECT COUNT(*) FROM votes")
    stats['total_votes'] = c.fetchone()[0]
    
    c.execute("SELECT COUNT(*) FROM candidates")
    stats['total_candidates'] = c.fetchone()[0]
    
    conn.close()
    return stats

@app.get("/api/admin/analytics")
def get_analytics(user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    
    # Voter ID distribution
    c.execute("SELECT status, COUNT(*) FROM voter_ids GROUP BY status")
    voter_stats = dict(c.fetchall())
    
    # Participation rate (Votes / Voters)
    c.execute("SELECT COUNT(DISTINCT username_or_voter_id) FROM users WHERE role='voter'")
    registered = c.fetchone()[0] or 1
    c.execute("SELECT COUNT(DISTINCT voter_id) FROM votes")
    voted = c.fetchone()[0] or 0
    
    # Participation by election
    c.execute("""
        SELECT e.id, e.title, COUNT(v.id) as vote_count
        FROM elections e
        LEFT JOIN votes v ON e.id = v.election_id
        GROUP BY e.id
    """)
    election_trends = [{"id": r[0], "title": r[1], "votes": r[2]} for r in c.fetchall()]
    
    conn.close()
    return {
        "voter_stats": voter_stats,
        "participation": round((voted / registered) * 100, 1),
        "election_trends": election_trends
    }

@app.get("/api/admin/audit")
def get_audit_log(user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    c.execute("SELECT * FROM audit_log ORDER BY id DESC LIMIT 200")
    logs = [dict(r) for r in c.fetchall()]
    conn.close()
    return logs

@app.delete("/api/admin/audit")
def clear_audit_log(user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute("DELETE FROM audit_log")
    conn.commit()
    conn.close()
    
    add_audit("system", "Audit log cleared by admin")
    return {"message": "Audit log cleared"}

# Voter ID management
@app.get("/api/admin/voter_ids")
def get_voter_ids(user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    
    # We want to know if they have voted... this is complex so let's simplify for performance
    # Actually, we can just return voter IDs and calculate votes later, or do a nice join
    c.execute('''
        SELECT v.*, 
               CASE WHEN EXISTS(SELECT 1 FROM votes WHERE voter_id = v.id) THEN 1 ELSE 0 END as has_voted
        FROM voter_ids v
        ORDER BY v.created_at DESC
    ''')
    res = [dict(r) for r in c.fetchall()]
    conn.close()
    return res

@app.post("/api/admin/voter_ids")
def create_voter_id(req: VoterIdReq, user: dict = Depends(require_admin)):
    vid = req.id.strip().upper()
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    try:
        c.execute("INSERT INTO voter_ids (id, created_at) VALUES (?, ?)", 
                 (vid, datetime.datetime.now().isoformat()))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.close()
        raise HTTPException(status_code=400, detail="Voter ID exists")
    conn.close()
    add_audit("admin", f"Created Voter ID: {vid}")
    return {"message": "Created successfully"}

@app.post("/api/admin/voter_ids/bulk")
def bulk_voter_ids(req: BulkReq, user: dict = Depends(require_admin)):
    prefix = req.prefix.upper()
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    
    now = datetime.datetime.now().isoformat()
    created = 0
    for i in range(req.start, req.start + req.count):
        vid = f"{prefix}-{str(i).zfill(3)}"
        try:
            c.execute("INSERT INTO voter_ids (id, created_at) VALUES (?, ?)", (vid, now))
            created += 1
        except sqlite3.IntegrityError:
            pass # ignore duplicates
            
    conn.commit()
    conn.close()
    add_audit("admin", f"Bulk created {created} Voter IDs (Prefix: {prefix})")
    return {"message": f"Created {created} IDs"}

@app.get("/api/admin/voter_ids/export")
def export_voter_ids(user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    c.execute("SELECT * FROM voter_ids WHERE status='available'")
    rows = c.fetchall()
    conn.close()
    
    csv_str = "Voter ID,Status,Created At\n"
    for r in rows:
        csv_str += f"{r['id']},{r['status']},{r['created_at']}\n"
    
    return Response(content=csv_str, media_type="text/csv", headers={"Content-Disposition": "attachment; filename=voter_ids_available.csv"})

@app.post("/api/admin/voter_ids/import")
async def import_voter_ids(file: UploadFile = File(...), user: dict = Depends(require_admin)):
    if not file.filename.endswith('.csv'):
        raise HTTPException(status_code=400, detail="Only CSV files allowed")
    
    import csv
    import io
    
    content = await file.read()
    df = io.StringIO(content.decode('utf-8'))
    reader = csv.reader(df)
    
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    now = datetime.datetime.now().isoformat()
    imported = 0
    
    for row in reader:
        if not row: continue
        vid = row[0].strip().upper()
        if not vid or vid == "VOTER ID": continue # Skip empty or header
        
        try:
            c.execute("INSERT INTO voter_ids (id, status, created_at) VALUES (?, 'available', ?)", (vid, now))
            imported += 1
        except sqlite3.IntegrityError:
            continue
            
    conn.commit()
    conn.close()
    add_audit("admin", f"Imported {imported} Voter IDs from {file.filename}")
    return {"message": f"Imported {imported} IDs"}

@app.delete("/api/admin/voter_ids/{vid}")
def delete_voter_id(vid: str, user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute("DELETE FROM voter_ids WHERE id = ?", (vid,))
    conn.commit()
    conn.close()
    add_audit("admin", f"Deleted Voter ID: {vid}")
    return {"message": "Deleted"}

# Election Management
@app.post("/api/admin/elections")
def create_election(req: ElectionReq, user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    eid = 'EL' + str(int(time.time() * 1000))
    c.execute("INSERT INTO elections (id, title, description, status, created_at) VALUES (?, ?, ?, 'draft', ?)",
             (eid, req.title, req.description, datetime.datetime.now().isoformat()))
    conn.commit()
    conn.close()
    add_audit("admin", f"Created election: {req.title}")
    return {"message": "Created"}

@app.patch("/api/admin/elections/{eid}")
def update_election_status(eid: str, status: dict, user: dict = Depends(require_admin)):
    new_status = status.get('status')
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    
    ends_at = None
    if new_status == 'active':
        # Auto-end in 24 hours from now
        ends_at = (datetime.datetime.now() + datetime.timedelta(hours=24)).isoformat()
        c.execute("UPDATE elections SET status = 'ended' WHERE status = 'active' AND id != ?", (eid,))
        c.execute("UPDATE elections SET status = ?, ends_at = ? WHERE id = ?", (new_status, ends_at, eid))
    else:
        c.execute("UPDATE elections SET status = ? WHERE id = ?", (new_status, eid))
        
    conn.commit()
    conn.close()
    add_audit("admin", f"Set election {eid} status to {new_status}")
    return {"message": "Updated"}

@app.delete("/api/admin/elections/{eid}")
def delete_election(eid: str, user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute("DELETE FROM elections WHERE id = ?", (eid,))
    c.execute("DELETE FROM candidates WHERE election_id = ?", (eid,))
    c.execute("DELETE FROM votes WHERE election_id = ?", (eid,))
    conn.commit()
    conn.close()
    add_audit("admin", f"Deleted election {eid}")
    return {"message": "Deleted"}

# Candidate Management
@app.post("/api/admin/candidates")
def add_candidate(req: CandidateReq, user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    cid = 'C' + str(int(time.time() * 1000))
    c.execute("INSERT INTO candidates (id, election_id, name, position, bio) VALUES (?, ?, ?, ?, ?)",
             (cid, req.election_id, req.name, req.position, req.bio))
    conn.commit()
    conn.close()
    add_audit("admin", f"Added candidate {req.name} to {req.election_id}")
    return {"message": "Added"}

def get_stats_admin(user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    
    stats = {}
    c.execute("SELECT COUNT(*) FROM voter_ids")
    stats['total_voters'] = c.fetchone()[0]
    
    c.execute("SELECT COUNT(*) FROM elections")
    stats['total_elections'] = c.fetchone()[0]
    
    c.execute("SELECT COUNT(*) FROM votes")
    stats['total_votes'] = c.fetchone()[0]
    
    c.execute("SELECT COUNT(*) FROM candidates")
    stats['total_candidates'] = c.fetchone()[0]
    
    # Simple recent activity from audit log
    c.execute("SELECT message, timestamp FROM audit_log ORDER BY timestamp DESC LIMIT 10")
    stats['recent_activities'] = [dict(r) for r in c.fetchall()]
    
    conn.close()
    return stats

@app.get("/api/stats/admin")
def route_get_stats_admin(user: dict = Depends(require_admin)):
    return get_stats_admin(user)

@app.get("/api/admin/overview")
def get_admin_overview_v2(user: dict = Depends(require_admin)):
    return get_stats_admin(user)

@app.post("/api/admin/elections/{eid}/status")
def post_election_status(eid: str, data: dict, user: dict = Depends(require_admin)):
    new_status = data.get('status')
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    
    if new_status == 'active':
        # Deactivate other active elections
        c.execute("UPDATE elections SET status = 'ended' WHERE status = 'active' AND id != ?", (eid,))
    
    c.execute("UPDATE elections SET status = ? WHERE id = ?", (new_status, eid))
    conn.commit()
    conn.close()
    add_audit("admin", f"Election {eid} status changed to {new_status}")
    return {"message": "Status updated"}

@app.get("/api/admin/candidates/{eid}")
def get_admin_candidates_by_election(eid: str, user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    c.execute("SELECT * FROM candidates WHERE election_id = ?", (eid,))
    rows = c.fetchall()
    conn.close()
    return [dict(r) for r in rows]

@app.delete("/api/admin/candidates/{cid}")
def delete_candidate(cid: str, user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute("DELETE FROM candidates WHERE id = ?", (cid,))
    conn.commit()
    conn.close()
    add_audit("admin", f"Removed candidate {cid}")
    return {"message": "Deleted"}

@app.get("/api/admin/positions/{eid}")
def get_admin_positions(eid: str, user: dict = Depends(require_admin)):
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()
    c.execute("SELECT DISTINCT position FROM candidates WHERE election_id = ?", (eid,))
    positions = [r['position'] for r in c.fetchall()]
    c.execute("SELECT position, priority FROM position_priorities WHERE election_id = ?", (eid,))
    priorities = {r['position']: r['priority'] for r in c.fetchall()}
    result = [{"position": pos, "priority": priorities.get(pos, 0)} for pos in positions]
    conn.close()
    return sorted(result, key=lambda x: x['priority'])

@app.post("/api/admin/positions/order")
def update_position_order(data: dict, user: dict = Depends(require_admin)):
    eid = data.get('election_id')
    orders = data.get('orders', [])
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    for item in orders:
        c.execute("""
            INSERT INTO position_priorities (election_id, position, priority)
            VALUES (?, ?, ?)
            ON CONFLICT(election_id, position) DO UPDATE SET priority = excluded.priority
        """, (eid, item.get('position'), item.get('priority', 0)))
    conn.commit()
    conn.close()
    add_audit("admin", f"Updated candidate sequence for election {eid}")
    return {"message": "Order updated"}

# ─── End of Aligned Endpoints ───

# Mount frontend files (Keep this AT THE END so it doesn't override API endpoints)
import os
app.mount("/", StaticFiles(directory=os.path.dirname(os.path.abspath(__file__)), html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
