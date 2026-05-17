# 🗳️ BallotBox - Secure Online Voting System

A professional, FastAPI-based online voting system for schools and organizations.

## 🚀 Getting Started

To start the project in your terminal, follow these steps:

### 1. Install Dependencies
Ensure you have the required Python packages:
```bash
python3 -m pip install fastapi uvicorn python-multipart
```

### 2. Run the Application
Start the development server using the following command:
```bash
python3 -m uvicorn backend:app --reload
```

- **Open in Browser**: [http://127.0.0.1:8000](http://127.0.0.1:8000)
- **Admin Dashboard**: [http://127.0.0.1:8000/admin-login](http://127.0.0.1:8000/admin-login)

### 🔑 Admin Credentials
- **Username**: `admin`
- **Password**: `admin123`

---

## 🛠️ Key Features
- **CSV Import**: Upload existing student ID lists directly.
- **Secure Auth**: PBKDF2-HMAC-SHA256 password hashing.
- **Real-time Analytics**: Participation gauges and election countdowns.
- **Audit Logs**: Complete traceability for all system actions.

---

### 🛡️ Reset System
If you need to wipe all data and start fresh, simply delete the `ballotbox.db` file and restart the server.
