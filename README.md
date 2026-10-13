# DataSphere AI — Phase 1

AI-powered natural language analytics platform for PostgreSQL databases.

## Project Structure

```
datasphere-ai/
├── backend/          # Node.js + Express API (port 5000)
├── frontend/         # React + Vite + Tailwind (port 5173)
└── ai-pipeline/      # Python FastAPI + LangChain (port 8000)
```

## Quick Start

### 1. System Database Setup
```sql
CREATE DATABASE datasphere_system;
CREATE USER datasphere_user WITH ENCRYPTED PASSWORD 'your_secure_password';
GRANT ALL PRIVILEGES ON DATABASE datasphere_system TO datasphere_user;
\c datasphere_system
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
```

### 2. Backend
```bash
cd backend
npm install
npm run dev
```

### 3. Frontend
```bash
cd frontend
npm install
npm run dev
```

### 4. AI Pipeline
```bash
cd ai-pipeline
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

## Phase 1 Modules
- **Module 1**: User Authentication & Access Control
- **Module 2**: Database Connection & Schema Extraction
- **Module 3**: Intent Understanding (AI)
- **Module 4**: Query Planning & SQL Generation (AI)
