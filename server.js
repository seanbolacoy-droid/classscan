const express = require("express");
const mysql = require("mysql2/promise");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const Tesseract = require("tesseract.js");
const cron = require("node-cron");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
require("dotenv").config();

const app = express();

app.get("/api/check-face-table", async (req, res) => {
    try {
        const [rows] = await db.execute(
            "SHOW TABLES LIKE 'face_enrollments'"
        );

        res.json({
            exists: rows.length > 0,
            message: rows.length > 0
                ? "Face enrollment table exists."
                : "Face enrollment table does not exist."
        });
    } catch (error) {
        console.error("Face table check failed:", error.message);
        res.status(500).json({
            message: "Could not check face enrollment table."
        });
    }
});

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024
    },
    fileFilter: (req, file, callback) => {
        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (allowedTypes.includes(file.mimetype)) {
            callback(null, true);
        } else {
            callback(
                new Error("Please upload a JPG, PNG, or WEBP image.")
            );
        }
    }
});

app.post("/api/schedules/recognize", (req, res) => {
    upload.single("timetable")(req, res, async (uploadError) => {
        if (uploadError) {
            return res.status(400).json({
                message: uploadError.message
            });
        }

        if (!req.file) {
            return res.status(400).json({
                message: "Please upload a timetable image."
            });
        }

        let worker;

        try {
            worker = await Tesseract.createWorker("eng");

            const result = await worker.recognize(req.file.buffer);

            return res.json({
                message: "Image text recognized successfully.",
                extractedText: result.data.text
            });
        } catch (error) {
            console.error("Timetable OCR error:", error.message);

            return res.status(500).json({
                message: "Could not read the timetable image."
            });
        } finally {
            if (worker) {
                await worker.terminate();
            }
        }
    });
});

app.use(express.json({ limit: "20kb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

function authenticateToken(req, res, next) {
    const token = req.cookies.classscan_token;

    if (!token) {
        return res.status(401).json({
            message: "Please log in first."
        });
    }

    try {
        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET
        );

        req.user = decoded;
        next();

    } catch (error) {
        return res.status(401).json({
            message: "Invalid or expired login session."
        });
    }
}

const db = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,

    ...(process.env.DB_HOST?.includes("aivencloud.com")
        ? {
            
ssl: {
    ca: fs.readFileSync(path.join(__dirname, "certs", "aiven-ca.pem")),
    rejectUnauthorized: true
}
        }
        : {}),

    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

async function createSectionSchedulesTable() {
    try {
        await db.execute(`
            CREATE TABLE IF NOT EXISTS section_schedules (
                id INT AUTO_INCREMENT PRIMARY KEY,
                section VARCHAR(100) NOT NULL UNIQUE,
                monday_start TIME NULL,
                tuesday_start TIME NULL,
                wednesday_start TIME NULL,
                thursday_start TIME NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                    ON UPDATE CURRENT_TIMESTAMP
            )
        `);

        console.log("Section schedules table is ready.");
    } catch (error) {
        console.error(
            "Could not create section schedules table:",
            error.message
        );
    }
}


// ==========================================
// CLASSSCAN ACCOUNT REGISTRATION
// ==========================================

app.post("/api/register", async (req, res) => {
    const { fullName, username, email, password } = req.body;

    if (
        typeof fullName !== "string" ||
        typeof username !== "string" ||
        typeof email !== "string" ||
        typeof password !== "string"
    ) {
        return res.status(400).json({
            message: "Please complete all required fields."
        });
    }

    const cleanFullName = fullName.trim();
    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanFullName || !cleanUsername || !cleanEmail || !password) {
        return res.status(400).json({
            message: "All fields are required."
        });
    }

    if (cleanFullName.length > 150) {
        return res.status(400).json({
            message: "Full name is too long."
        });
    }

    if (cleanUsername.length < 3 || cleanUsername.length > 100) {
        return res.status(400).json({
            message: "Username must be between 3 and 100 characters."
        });
    }

    if (
        cleanEmail.length > 255 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)
    ) {
        return res.status(400).json({
            message: "Please enter a valid email address."
        });
    }

    if (
        password.length < 8 ||
        Buffer.byteLength(password, "utf8") > 72
    ) {
        return res.status(400).json({
            message: "Password must be at least 8 characters and no more than 72 bytes."
        });
    }

    try {
        const passwordHash = await bcrypt.hash(password, 12);

        const [result] = await db.execute(
            `INSERT INTO users
                (full_name, username, email, password_hash)
             VALUES (?, ?, ?, ?)`,
            [
                cleanFullName,
                cleanUsername,
                cleanEmail,
                passwordHash
            ]
        );

        return res.status(201).json({
            success: true,
            message: "Account created successfully!",
            userId: result.insertId
        });

    } catch (error) {
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                message: "Username or email is already registered."
            });
        }

        console.error("Registration error:", error.message);

        return res.status(500).json({
            message: "Could not create your account. Please try again."
        });
    }
});

app.post("/api/login", async (req, res) => {
    const { username, password } = req.body;

    if (
        typeof username !== "string" ||
        typeof password !== "string" ||
        !username.trim() ||
        !password
    ) {
        return res.status(400).json({
            message: "Please enter your username and password."
        });
    }

    if (!process.env.JWT_SECRET) {
        return res.status(500).json({
            message: "Authentication is not configured."
        });
    }

    try {
        const [rows] = await db.execute(
            `SELECT id, full_name, username, email, password_hash
             FROM users
             WHERE username = ?
             LIMIT 1`,
            [username.trim()]
        );

        if (rows.length === 0) {
            return res.status(401).json({
                message: "Incorrect username or password."
            });
        }

        const user = rows[0];

        const passwordMatches = await bcrypt.compare(
            password,
            user.password_hash
        );

        if (!passwordMatches) {
            return res.status(401).json({
                message: "Incorrect username or password."
            });
        }

        const token = jwt.sign(
            { userId: user.id },
            process.env.JWT_SECRET,
            { expiresIn: "1d" }
        );

        res.cookie("classscan_token", token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            maxAge: 24 * 60 * 60 * 1000,
            path: "/"
        });

        return res.json({
            success: true,
            message: "Login successful!",
            user: {
                id: user.id,
                fullName: user.full_name,
                username: user.username,
                email: user.email
            }
        });

    } catch (error) {
        console.error("Login error:", error.message);

        return res.status(500).json({
            message: "Could not log in. Please try again."
        });
    }
});

app.post("/api/logout", (req, res) => {
    res.clearCookie("classscan_token", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/"
    });

    res.json({
        success: true,
        message: "Logged out successfully."
    });
});

async function markAbsentStudents() {
    try {
        const now = new Date();
        
        const currentTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Manila",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
}).format(now);

if (currentTime < "17:00") {
    console.log("Absence check skipped: it is before 5:00 PM in Manila.");
    return;
}

        const weekday = new Intl.DateTimeFormat("en-US", {
            timeZone: "Asia/Manila",
            weekday: "long"
        }).format(now).toLowerCase();

        const schoolDays = [
            "monday",
            "tuesday",
            "wednesday",
            "thursday"
        ];

        if (!schoolDays.includes(weekday)) {
            return;
        }

        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Manila",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).formatToParts(now);

        const dateParts = Object.fromEntries(
            parts.map(part => [part.type, part.value])
        );

        const attendanceDate =
            `${dateParts.year}-${dateParts.month}-${dateParts.day}`;

        const [result] = await db.execute(
            `INSERT INTO attendance
                (student_id, attendance_date, attendance_time, status)
             SELECT s.id, ?, '17:00:00', 'Absent'
             FROM students s
             WHERE NOT EXISTS (
                 SELECT 1
                 FROM attendance a
                 WHERE a.student_id = s.id
                   AND a.attendance_date = ?
             )
             AND EXISTS (
                 SELECT 1
                 FROM section_schedules ss
                 WHERE ss.section = s.section
             )
             ON DUPLICATE KEY UPDATE
             id = id`,
            [attendanceDate, attendanceDate]
        );

        console.log(
            `Automatic absence check completed for ${attendanceDate}. ` +
            `New absent records: ${result.affectedRows}`
        );
    } catch (error) {
        console.error("Automatic absence check error:", error.message);
    }
}

app.get("/api/health", (req, res) => {
    res.json({
        status: "ok",
        message: "CLASSSCAN backend is running"
    });
});

app.get("/api/auth/me", authenticateToken, async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT id, full_name, username, email
             FROM users
             WHERE id = ?
             LIMIT 1`,
            [req.user.userId]
        );

        if (rows.length === 0) {
            return res.status(401).json({
                message: "User account not found."
            });
        }

        res.json({
            authenticated: true,
            user: {
                id: rows[0].id,
                fullName: rows[0].full_name,
                username: rows[0].username,
                email: rows[0].email
            }
        });

    } catch (error) {
        console.error("Session verification error:", error.message);

        res.status(500).json({
            message: "Could not verify login session."
        });
    }
});

app.get("/api/db-test", async (req, res) => {
    try {
        const [rows] = await db.query(
            "SELECT DATABASE() AS databaseName"
        );

        res.json({
            status: "connected",
            database: rows[0].databaseName
        });
    } catch (error) {
        console.error("Database connection failed:", error.message);
        res.status(500).json({
            status: "error",
            message: "Could not connect to the database."
        });
    }
});

app.get("/api/students", async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT id, student_id AS studentId,
                    full_name AS studentName, section
             FROM students
             ORDER BY id DESC`
        );

        res.json(rows);
    } catch (error) {
        console.error("Fetch students error:", error);
        res.status(500).json({
            message: "Failed to load students."
        });
    }
});

app.get("/api/attendance/today", async (req, res) => {
    try {
        const dateParts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Manila",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).formatToParts(new Date());

        const parts = Object.fromEntries(
            dateParts.map(part => [part.type, part.value])
        );

        const today = `${parts.year}-${parts.month}-${parts.day}`;

        const [rows] = await db.execute(
            `SELECT
                s.student_id AS studentId,
                s.full_name AS studentName,
                DATE_FORMAT(a.attendance_date, '%Y-%m-%d') AS attendanceDate,
                a.attendance_time AS attendanceTime,
                a.status
             FROM attendance AS a
             JOIN students AS s ON s.id = a.student_id
             WHERE a.attendance_date = ?
             ORDER BY a.attendance_time DESC`,
            [today]
        );

        res.json(rows);
    } catch (error) {
        console.error("Fetch today's attendance error:", error.message);
        res.status(500).json({
            message: "Failed to load today's attendance."
        });
    }
});


app.post("/api/students", async (req, res) => {
    try {
        const { studentId, studentName, section } = req.body;

        if (
            typeof studentId !== "string" || !studentId.trim() ||
            typeof studentName !== "string" || !studentName.trim() ||
            typeof section !== "string" || !section.trim()
        ) {
            return res.status(400).json({
                message: "Please complete all student fields."
            });
        }

        const [result] = await db.execute(
            `INSERT INTO students
             (student_id, full_name, section)
             VALUES (?, ?, ?)`,
            [studentId.trim(), studentName.trim(), section.trim()]
        );

        res.status(201).json({
            message: "Student added successfully.",
            id: result.insertId
        });
    } catch (error) {
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                message: "That student ID already exists."
            });
        }

        console.error("Add student error:", error.message);
        res.status(500).json({
            message: "Failed to add student."
        });
    }
});

app.post("/api/students/:id/face-enrollment", async (req, res) => {
    const studentId = Number(req.params.id);
    const descriptor = req.body?.descriptor;

    if (!Number.isSafeInteger(studentId) || studentId < 1) {
        return res.status(400).json({
            message: "Invalid student record ID."
        });
    }

    if (
        !Array.isArray(descriptor) ||
        descriptor.length !== 128 ||
        !descriptor.every(
            value => typeof value === "number" && Number.isFinite(value)
        )
    ) {
        return res.status(400).json({
            message: "A valid 128-number face descriptor is required."
        });
    }

    try {
        const [students] = await db.execute(
            "SELECT id FROM students WHERE id = ?",
            [studentId]
        );

        if (students.length === 0) {
            return res.status(404).json({
                message: "Student not found."
            });
        }

        await db.execute(
            `INSERT INTO face_enrollments
                (student_id, face_descriptor)
             VALUES (?, ?)
             ON DUPLICATE KEY UPDATE
                face_descriptor = VALUES(face_descriptor),
                created_at = CURRENT_TIMESTAMP`,
            [studentId, JSON.stringify(descriptor)]
        );

        res.status(201).json({
            message: "Face enrollment saved."
        });
    } catch (error) {
        console.error("Face enrollment error:", error.message);
        res.status(500).json({
            message: "Could not save face enrollment."
        });
    }
});


app.post("/api/face-match", async (req, res) => {
    const descriptor = req.body?.descriptor;
        return res.status(410).json({
        matched: false,
        message: "Automatic face matching is disabled."
    });

    if (
        !Array.isArray(descriptor) ||
        descriptor.length !== 128 ||
        !descriptor.every(
            value =>
                typeof value === "number" &&
                Number.isFinite(value)
        )
    ) {
        return res.status(400).json({
            message: "A valid 128-number face descriptor is required."
        });
    }

    try {
        const [rows] = await db.execute(
            `SELECT
                s.id AS id,
                s.student_id AS studentId,
                s.full_name AS studentName,
                s.section AS section,
                fe.face_descriptor AS faceDescriptor
             FROM face_enrollments AS fe
             JOIN students AS s
                ON s.id = fe.student_id`
        );

        let bestMatch = null;
        let bestDistance = Infinity;

        for (const row of rows) {
            let savedDescriptor = row.faceDescriptor;

            // MySQL may return JSON as a string.
            if (typeof savedDescriptor === "string") {
                try {
                    savedDescriptor = JSON.parse(savedDescriptor);
                } catch {
                    continue;
                }
            }

            // Skip invalid or incomplete saved descriptors.
            if (
                !Array.isArray(savedDescriptor) ||
                savedDescriptor.length !== 128 ||
                !savedDescriptor.every(
                    value =>
                        typeof value === "number" &&
                        Number.isFinite(value)
                )
            ) {
                continue;
            }

            // Calculate Euclidean distance between the faces.
            let sum = 0;

            for (let i = 0; i < 128; i++) {
                const difference =
                    descriptor[i] - savedDescriptor[i];

                sum += difference * difference;
            }

            const distance = Math.sqrt(sum);

            if (distance < bestDistance) {
                bestDistance = distance;
                bestMatch = row;
            }
        }

        // Keep the existing distance threshold.
        if (!bestMatch || bestDistance > 0.5) {
            return res.json({
                matched: false,
                message: "No sufficiently close enrolled face match."
            });
        }

        return res.json({
            matched: true,
            student: {
                id: bestMatch.id,
                studentId: bestMatch.studentId,
                studentName: bestMatch.studentName,
                section: bestMatch.section
            },
            distance: Number(bestDistance.toFixed(4)),
            message:
                "Candidate match found. Verify before recording attendance."
        });
    } catch (error) {
        console.error("Face matching error:", error.message);

        return res.status(500).json({
            message: "Could not compare enrolled faces."
        });
    }
});

app.delete("/api/students/:id/face-enrollment", async (req, res) => {
    const studentId = Number(req.params.id);

    if (!Number.isSafeInteger(studentId) || studentId < 1) {
        return res.status(400).json({
            message: "Invalid student record ID."
        });
    }

    try {
        const [result] = await db.execute(
            "DELETE FROM face_enrollments WHERE student_id = ?",
            [studentId]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                message: "No face enrollment found for that student."
            });
        }

        res.json({
            message: "Face enrollment deleted."
        });
    } catch (error) {
        console.error("Delete face enrollment error:", error.message);
        res.status(500).json({
            message: "Could not delete face enrollment."
        });
    }
});

app.delete("/api/students/:id", async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id < 1) {
        return res.status(400).json({
            message: "Invalid student ID."
        });
    }

    try {
        const [result] = await db.execute(
            "DELETE FROM students WHERE id = ?",
            [id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                message: "Student not found."
            });
        }

        res.json({
            message: "Student deleted successfully."
        });
    } catch (error) {
        console.error("Delete student error:", error.message);
        res.status(500).json({
            message: "Failed to delete student."
        });
    }
});

app.get("/api/emergency/sessions/active", authenticateToken, async (req, res) => {
    try {
        const section = String(req.query.section || "").trim();

        if (!section) {
            return res.status(400).json({ message: "Section is required." });
        }

        const [sessions] = await db.execute(
            `SELECT id, section, started_at, ended_at, status
             FROM emergency_sessions
             WHERE section = ? AND status = 'active'
             ORDER BY id DESC
             LIMIT 1`,
            [section]
        );

        if (!sessions.length) {
            return res.json({ session: null, students: [] });
        }

        const session = sessions[0];

        const [students] = await db.execute(
            `SELECT
                s.id,
                s.student_id AS studentId,
                s.full_name AS studentName,
                s.section,
                eh.status AS headcountStatus,
                eh.marked_at AS markedAt
             FROM emergency_headcount eh
             INNER JOIN students s ON s.id = eh.student_id
             WHERE eh.session_id = ?
             ORDER BY s.full_name ASC`,
            [session.id]
        );

        res.json({ session, students });
    } catch (error) {
        console.error("Emergency session retrieval failed:", error);
        res.status(500).json({ message: "Failed to retrieve emergency session." });
    }
});

app.post("/api/emergency/sessions", authenticateToken, async (req, res) => {
    let connection;

    try {
        const section = String(req.body.section || "").trim();

        if (!section) {
            return res.status(400).json({ message: "Section is required." });
        }

        connection = await db.getConnection();
        await connection.beginTransaction();

        const [existingSessions] = await connection.execute(
            `SELECT id
             FROM emergency_sessions
             WHERE section = ? AND status = 'active'
             LIMIT 1
             FOR UPDATE`,
            [section]
        );

        if (existingSessions.length) {
            await connection.rollback();
            return res.status(409).json({
                message: "An active emergency session already exists for this section."
            });
        }

        const [studentRows] = await connection.execute(
            "SELECT id FROM students WHERE section = ?",
            [section]
        );

        if (!studentRows.length) {
            await connection.rollback();
            return res.status(404).json({
                message: "No students were found in this section."
            });
        }

        const [sessionResult] = await connection.execute(
            `INSERT INTO emergency_sessions (section, status)
             VALUES (?, 'active')`,
            [section]
        );

        const sessionId = sessionResult.insertId;

        await connection.execute(
            `INSERT INTO emergency_headcount (session_id, student_id, status)
             SELECT ?, id, 'unaccounted'
             FROM students
             WHERE section = ?`,
            [sessionId, section]
        );

        await connection.commit();

        res.status(201).json({
            message: "Emergency headcount session started.",
            session: {
                id: sessionId,
                section,
                status: "active"
            }
        });
    } catch (error) {
        if (connection) await connection.rollback();

        console.error("Emergency session creation failed:", error);
        res.status(500).json({ message: "Failed to start emergency session." });
    } finally {
        if (connection) connection.release();
    }
});

app.patch("/api/emergency/sessions/:sessionId/students/:studentId",
    authenticateToken,
    async (req, res) => {
        try {
            const sessionId = Number(req.params.sessionId);
            const studentId = Number(req.params.studentId);
            const status = String(req.body.status || "");

            const allowedStatuses = ["unaccounted", "accounted", "verify"];

            if (
                !Number.isInteger(sessionId) || sessionId < 1 ||
                !Number.isInteger(studentId) || studentId < 1 ||
                !allowedStatuses.includes(status)
            ) {
                return res.status(400).json({
                    message: "Invalid session, student, or headcount status."
                });
            }

            const [result] = await db.execute(
                `UPDATE emergency_headcount eh
                 INNER JOIN emergency_sessions es
                    ON es.id = eh.session_id
                 INNER JOIN students s
                    ON s.id = eh.student_id
                 SET eh.status = ?, eh.marked_at = CURRENT_TIMESTAMP
                 WHERE eh.session_id = ?
                   AND eh.student_id = ?
                   AND es.status = 'active'
                   AND s.section = es.section`,
                [status, sessionId, studentId]
            );

            if (result.affectedRows === 0) {
                const [existing] = await db.execute(
                    `SELECT eh.id
                     FROM emergency_headcount eh
                     INNER JOIN emergency_sessions es
                        ON es.id = eh.session_id
                     WHERE eh.session_id = ?
                       AND eh.student_id = ?
                       AND es.status = 'active'`,
                    [sessionId, studentId]
                );

                if (!existing.length) {
                    return res.status(404).json({
                        message: "Active session or student record not found."
                    });
                }
            }

            res.json({ message: "Headcount status updated." });
        } catch (error) {
            console.error("Emergency status update failed:", error);
            res.status(500).json({
                message: "Failed to update headcount status."
            });
        }
    }
);

app.post("/api/emergency/sessions/:sessionId/end",
    authenticateToken,
    async (req, res) => {
        try {
            const sessionId = Number(req.params.sessionId);

            if (!Number.isInteger(sessionId) || sessionId < 1) {
                return res.status(400).json({ message: "Invalid session ID." });
            }

            const [result] = await db.execute(
                `UPDATE emergency_sessions
                 SET status = 'ended', ended_at = CURRENT_TIMESTAMP
                 WHERE id = ? AND status = 'active'`,
                [sessionId]
            );

            if (result.affectedRows === 0) {
                return res.status(404).json({
                    message: "Active emergency session not found."
                });
            }

            res.json({ message: "Emergency headcount session ended." });
        } catch (error) {
            console.error("Emergency session ending failed:", error);
            res.status(500).json({
                message: "Failed to end emergency session."
            });
        }
    }
);

const PORT = Number(process.env.PORT || 3000);

app.post("/api/attendance/record", async (req, res) => {
    const studentId = Number(req.body?.studentId);

    if (!Number.isSafeInteger(studentId) || studentId < 1) {
        return res.status(400).json({
            message: "A valid student ID is required."
        });
    }

    try {
        const [students] = await db.execute(
            `SELECT id, section
             FROM students
             WHERE id = ?`,
            [studentId]
        );

        if (students.length === 0) {
            return res.status(404).json({
                message: "Student not found."
            });
        }

        const student = students[0];
        const now = new Date();

        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Manila",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).formatToParts(now);

        const dateParts = Object.fromEntries(
            parts.map(part => [part.type, part.value])
        );

        const attendanceDate =
            `${dateParts.year}-${dateParts.month}-${dateParts.day}`;

        const attendanceTime = new Intl.DateTimeFormat("en-GB", {
            timeZone: "Asia/Manila",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23"
        }).format(now);

        const weekday = new Intl.DateTimeFormat("en-US", {
            timeZone: "Asia/Manila",
            weekday: "long"
        }).format(now).toLowerCase();

        const startTimeColumns = {
            monday: "monday_start",
            tuesday: "tuesday_start",
            wednesday: "wednesday_start",
            thursday: "thursday_start"
        };

        const startTimeColumn = startTimeColumns[weekday];

        if (!startTimeColumn) {
            return res.status(400).json({
                message: "Attendance recording is available Monday through Thursday only."
            });
        }

        const [schedules] = await db.execute(
            `SELECT ${startTimeColumn} AS startTime
             FROM section_schedules
             WHERE section = ?`,
            [student.section]
        );

        if (
            schedules.length === 0 ||
            !schedules[0].startTime
        ) {
            return res.status(409).json({
                message: "No confirmed schedule was found for this student's section."
            });
        }

        const startTime = String(schedules[0].startTime);
        const currentTime = attendanceTime;

        const status =
            currentTime <= startTime ? "Present" : "Late";

        try {
            await db.execute(
                `INSERT INTO attendance
                    (student_id, attendance_date, attendance_time, status)
                 VALUES (?, ?, ?, ?)`,
                [studentId, attendanceDate, attendanceTime, status]
            );

            return res.status(201).json({
                recorded: true,
                message: `${status} attendance recorded successfully.`,
                attendanceDate,
                attendanceTime,
                status
            });
        } catch (error) {
            if (error.code === "ER_DUP_ENTRY") {
                return res.status(409).json({
                    recorded: false,
                    message: "Attendance has already been recorded today."
                });
            }

            throw error;
        }
    } catch (error) {
        console.error("Record attendance error:", error.message);

        return res.status(500).json({
            message: "Could not record attendance."
        });
    }
});


app.post("/api/schedules/save", async (req, res) => {
    const { section, monday, tuesday, wednesday, thursday } =
        req.body || {};

    const times = [monday, tuesday, wednesday, thursday];

    if (typeof section !== "string" || !section.trim()) {
        return res.status(400).json({
            message: "Please provide a section name."
        });
    }

    const validTime = value =>
        typeof value === "string" &&
        /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

    if (!times.every(validTime)) {
        return res.status(400).json({
            message: "Enter a valid start time for all four school days using HH:MM format."
        });
    }

    try {
        await db.execute(
            `INSERT INTO section_schedules
                (section, monday_start, tuesday_start,
                 wednesday_start, thursday_start)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                monday_start = VALUES(monday_start),
                tuesday_start = VALUES(tuesday_start),
                wednesday_start = VALUES(wednesday_start),
                thursday_start = VALUES(thursday_start)`,
            [
                section.trim(),
                `${monday}:00`,
                `${tuesday}:00`,
                `${wednesday}:00`,
                `${thursday}:00`
            ]
        );

        return res.json({
            message: "Section schedule saved successfully."
        });
    } catch (error) {
        console.error("Save schedule error:", error.message);

        return res.status(500).json({
            message: "Could not save the section schedule."
        });
    }
});

(async () => {
    await createSectionSchedulesTable();

    cron.schedule(
        "0 17 * * 1-4",
        async () => {
            await markAbsentStudents();
        },
        {
            timezone: "Asia/Manila"
        }
    );

    const now = new Date();

    const weekday = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Manila",
        weekday: "long"
    }).format(now).toLowerCase();

    const currentTime = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Manila",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    }).format(now);

    if (
        ["monday", "tuesday", "wednesday", "thursday"].includes(weekday) &&
        currentTime >= "17:00"
    ) {
        await markAbsentStudents();
    }

    app.listen(PORT, "0.0.0.0", () => {
        console.log(`CLASSSCAN server running on port ${PORT}`);
        console.log(
            "Automatic absence check scheduled for 5:00 PM, Monday–Thursday."
        );
    });
})();
