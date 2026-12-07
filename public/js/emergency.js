
(() => {
    "use strict";

    const sectionSelect = document.getElementById("sectionSelect");
    const rosterBody = document.getElementById("emergencyRoster");
    const searchInput = document.getElementById("studentSearch");
    const sessionBadge = document.getElementById("sessionBadge");
    const sessionMessage = document.getElementById("sessionMessage");
    const rosterMessage = document.getElementById("rosterMessage");
    const startButton = document.getElementById("startSessionButton");
    const endButton = document.getElementById("endSessionButton");

    const totalCount = document.getElementById("totalStudentsCount");
    const accountedCount = document.getElementById("accountedCount");
    const verificationCount = document.getElementById("verificationCount");
    const unaccountedCount = document.getElementById("unaccountedCount");

    let students = [];
    let statuses = new Map();
    let sessionActive = false;
    let sessionSection = "";
    let sessionId = null;

    function getDatabaseId(student) {
        return String(student.id ?? "");
    }

    function getStudentId(student) {
        return String(student.studentId ?? student.student_id ?? "");
    }

    function getStudentName(student) {
        return String(
            student.studentName ??
            student.name ??
            student.student_name ??
            "Unnamed student"
        );
    }

    function getStudentSection(student) {
        return String(student.section ?? "");
    }

    function toDatabaseStatus(status) {
        return status === "waiting" ? "unaccounted" : status;
    }

    function fromDatabaseStatus(status) {
        return status === "unaccounted" ? "waiting" : status;
    }

    function escapeHTML(value) {
        return String(value).replace(/[&<>"']/g, character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        }[character]));
    }

    function setMessage(element, message, isError = false) {
        element.textContent = message;
        element.classList.toggle("error-text", isError);
    }

    async function getResponseData(response) {
        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            throw new Error(data.message || `Server returned ${response.status}`);
        }

        return data;
    }

    async function loadStudents() {
        try {
            const response = await fetch("/api/students", {
                credentials: "same-origin"
            });

            const data = await getResponseData(response);

            students = Array.isArray(data)
                ? data
                : (Array.isArray(data.students) ? data.students : []);

            const sections = [
                ...new Set(
                    students
                        .map(getStudentSection)
                        .filter(Boolean)
                )
            ].sort((a, b) => a.localeCompare(b));

            sectionSelect.innerHTML =
                '<option value="">Select a section</option>';

            sections.forEach(section => {
                const option = document.createElement("option");
                option.value = section;
                option.textContent = section;
                sectionSelect.appendChild(option);
            });

            if (!sections.length) {
                sectionSelect.innerHTML =
                    '<option value="">No sections found</option>';

                setMessage(
                    rosterMessage,
                    "No student sections were returned. Check your student records.",
                    true
                );
            } else {
                setMessage(
                    rosterMessage,
                    `${students.length} student record(s) loaded from ClassScan.`
                );
            }

            updateSummary();
            renderRoster();

        } catch (error) {
            sectionSelect.innerHTML =
                '<option value="">Unable to load sections</option>';

            setMessage(
                rosterMessage,
                "Could not load students. Check the server, database, and login session.",
                true
            );

            console.error("Emergency student loading failed:", error);
        }
    }

    async function loadActiveSession() {
        const section = sectionSelect.value;

        statuses.clear();

        if (!section) {
            sessionActive = false;
            sessionId = null;
            sessionSection = "";

            sectionSelect.disabled = false;
            startButton.disabled = false;
            endButton.disabled = true;

            sessionBadge.textContent = "No active session";
            sessionBadge.className = "emergency-session-badge inactive";

            setMessage(
                sessionMessage,
                "Select a section before starting a headcount session."
            );

            renderRoster();
            return;
        }

        try {
            const response = await fetch(
                `/api/emergency/sessions/active?section=${encodeURIComponent(section)}`,
                { credentials: "same-origin" }
            );

            const data = await getResponseData(response);

            if (!data.session) {
                sessionActive = false;
                sessionId = null;
                sessionSection = "";

                sectionSelect.disabled = false;
                startButton.disabled = false;
                endButton.disabled = true;

                sessionBadge.textContent = "No active session";
                sessionBadge.className = "emergency-session-badge inactive";

                setMessage(
                    sessionMessage,
                    `Section ${section} selected. Start a headcount session when ready.`
                );

                renderRoster();
                return;
            }

            sessionActive = true;
            sessionId = Number(data.session.id);
            sessionSection = data.session.section;

            (data.students || []).forEach(student => {
                statuses.set(
                    getDatabaseId(student),
                    fromDatabaseStatus(student.headcountStatus)
                );
            });

            sectionSelect.value = sessionSection;
            sectionSelect.disabled = true;
            startButton.disabled = true;
            endButton.disabled = false;

            sessionBadge.textContent = "Session active";
            sessionBadge.className = "emergency-session-badge active";

            setMessage(
                sessionMessage,
                `An active headcount session for ${sessionSection} has been restored.`
            );

            renderRoster();

        } catch (error) {
            console.error("Active emergency session loading failed:", error);

            setMessage(
                sessionMessage,
                error.message || "Could not retrieve the active emergency session.",
                true
            );

            renderRoster();
        }
    }

    function getVisibleStudents() {
        const section = sessionActive
            ? sessionSection
            : sectionSelect.value;

        const query = searchInput.value.trim().toLowerCase();

        return students.filter(student => {
            const matchesSection =
                getStudentSection(student) === section;

            const searchable = (
                `${getStudentId(student)} ` +
                `${getStudentName(student)} ` +
                `${getStudentSection(student)}`
            ).toLowerCase();

            return matchesSection && searchable.includes(query);
        });
    }

    function renderRoster() {
        const section = sessionActive
            ? sessionSection
            : sectionSelect.value;

        if (!section) {
            rosterBody.innerHTML =
                '<tr><td colspan="5" class="emergency-empty">Select a section to view its student roster.</td></tr>';

            updateSummary();
            return;
        }

        const visibleStudents = getVisibleStudents();

        if (!visibleStudents.length) {
            rosterBody.innerHTML =
                '<tr><td colspan="5" class="emergency-empty">No matching students found in this section.</td></tr>';

            updateSummary();
            return;
        }

        rosterBody.innerHTML = visibleStudents.map(student => {
            const databaseId = getDatabaseId(student);
            const status = statuses.get(databaseId) || "waiting";

            const statusLabel =
                status === "accounted"
                    ? "Accounted for"
                    : status === "verify"
                        ? "Needs verification"
                        : "Not yet accounted for";

            const statusClass =
                status === "accounted"
                    ? "accounted"
                    : status === "verify"
                        ? "verify"
                        : "waiting";

            const disabled = !sessionActive ? "disabled" : "";

            return `
                <tr>
                    <td>${escapeHTML(getStudentId(student) || "—")}</td>
                    <td>${escapeHTML(getStudentName(student))}</td>
                    <td>${escapeHTML(getStudentSection(student))}</td>
                    <td>
                        <span class="emergency-status ${statusClass}">
                            ${statusLabel}
                        </span>
                    </td>
                    <td class="emergency-row-actions">
                        <button
                            type="button"
                            class="mini-action accounted-action"
                            data-student-id="${escapeHTML(databaseId)}"
                            data-status="accounted"
                            ${disabled}>
                            Accounted for
                        </button>

                        <button
                            type="button"
                            class="mini-action verify-action"
                            data-student-id="${escapeHTML(databaseId)}"
                            data-status="verify"
                            ${disabled}>
                            Needs verification
                        </button>

                        <button
                            type="button"
                            class="mini-action reset-action"
                            data-student-id="${escapeHTML(databaseId)}"
                            data-status="waiting"
                            ${disabled}>
                            Reset
                        </button>
                    </td>
                </tr>
            `;
        }).join("");

        updateSummary();
    }

    function updateSummary() {
        const section = sessionActive
            ? sessionSection
            : sectionSelect.value;

        const sectionStudents = students.filter(
            student => getStudentSection(student) === section
        );

        let accounted = 0;
        let verify = 0;

        sectionStudents.forEach(student => {
            const status =
                statuses.get(getDatabaseId(student)) || "waiting";

            if (status === "accounted") accounted++;
            if (status === "verify") verify++;
        });

        totalCount.textContent = sectionStudents.length;
        accountedCount.textContent = accounted;
        verificationCount.textContent = verify;

        unaccountedCount.textContent = Math.max(
            0,
            sectionStudents.length - accounted - verify
        );
    }

    async function startSession() {
        const section = sectionSelect.value;

        if (!section) {
            setMessage(
                sessionMessage,
                "Please select a section before starting a headcount.",
                true
            );
            return;
        }

        if (!students.some(student => getStudentSection(student) === section)) {
            setMessage(
                sessionMessage,
                "There are no student records available for this section.",
                true
            );
            return;
        }

        startButton.disabled = true;

        try {
            const response = await fetch("/api/emergency/sessions", {
                method: "POST",
                credentials: "same-origin",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ section })
            });

            const data = await getResponseData(response);

            setMessage(
                sessionMessage,
                data.message || "Headcount session started."
            );

            await loadActiveSession();

        } catch (error) {
            setMessage(
                sessionMessage,
                error.message || "Failed to start the headcount session.",
                true
            );

            startButton.disabled = false;
            console.error("Emergency session start failed:", error);
        }
    }

    async function updateStudentStatus(databaseId, status, button) {
        if (!sessionActive || !sessionId) return;

        button.disabled = true;

        try {
            const response = await fetch(
                `/api/emergency/sessions/${sessionId}/students/${databaseId}`,
                {
                    method: "PATCH",
                    credentials: "same-origin",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        status: toDatabaseStatus(status)
                    })
                }
            );

            await getResponseData(response);

            statuses.set(databaseId, status);
            renderRoster();

        } catch (error) {
            setMessage(
                sessionMessage,
                error.message || "Could not save the student's headcount status.",
                true
            );

            button.disabled = false;
            console.error("Emergency status update failed:", error);
        }
    }

    async function endSession() {
        if (!sessionActive || !sessionId) return;

        endButton.disabled = true;

        try {
            const response = await fetch(
                `/api/emergency/sessions/${sessionId}/end`,
                {
                    method: "POST",
                    credentials: "same-origin"
                }
            );

            const data = await getResponseData(response);

            sessionActive = false;
            sessionId = null;
            sessionSection = "";

            sectionSelect.disabled = false;
            startButton.disabled = false;
            endButton.disabled = true;

            sessionBadge.textContent = "Session ended";
            sessionBadge.className = "emergency-session-badge inactive";

            setMessage(
                sessionMessage,
                data.message || "Headcount session ended. Results have been saved."
            );

            renderRoster();

        } catch (error) {
            setMessage(
                sessionMessage,
                error.message || "Failed to end the headcount session.",
                true
            );

            endButton.disabled = false;
            console.error("Emergency session ending failed:", error);
        }
    }

    rosterBody.addEventListener("click", event => {
        const button = event.target.closest(
            "button[data-student-id][data-status]"
        );

        if (!button || !sessionActive) return;

        const databaseId = button.dataset.studentId;
        const status = button.dataset.status;

        if (!databaseId) return;

        updateStudentStatus(databaseId, status, button);
    });

    sectionSelect.addEventListener("change", loadActiveSession);

    searchInput.addEventListener("input", renderRoster);

    startButton.addEventListener("click", startSession);

    endButton.addEventListener("click", endSession);

    const emergencyVideo = document.getElementById("emergencyVideo");
    const emergencyCanvas = document.getElementById("emergencyCanvas");

    const startEmergencyCameraButton =
        document.getElementById("startEmergencyCamera");

    const stopEmergencyCameraButton =
        document.getElementById("stopEmergencyCamera");

    const emergencyCameraStatus =
        document.getElementById("emergencyCameraStatus");

    const emergencyDetectionStatus =
        document.getElementById("emergencyDetectionStatus");
    const emergencyFaceCount =
        document.getElementById("emergencyFaceCount");
    const cameraFacesSummary =
        document.getElementById("cameraFacesSummary");

    let emergencyCameraStream = null;
    let emergencyCameraRunning = false;
    let emergencyDetectionModelsLoaded = false;
    let emergencyDetectionFrame = null;
    let emergencyDetectionBusy = false;

    async function loadEmergencyFaceModel() {
        if (!window.faceapi) {
            throw new Error("Face API library did not load.");
        }

        if (emergencyDetectionModelsLoaded) return;

        emergencyDetectionStatus.textContent =
            "Loading face detection model...";

        await faceapi.nets.tinyFaceDetector.loadFromUri(
            "/models/tiny_face_detector"
        );

        emergencyDetectionModelsLoaded = true;
    }

    async function detectEmergencyFaces() {
        if (
            !emergencyCameraRunning ||
            !emergencyVideo ||
            emergencyVideo.readyState < 2
        ) {
            if (emergencyCameraRunning) {
                emergencyDetectionFrame =
                    requestAnimationFrame(detectEmergencyFaces);
            }
            return;
        }

        if (emergencyDetectionBusy) return;

        emergencyDetectionBusy = true;

        try {
            const width = emergencyVideo.videoWidth;
            const height = emergencyVideo.videoHeight;

            const detections = await faceapi.detectAllFaces(
                emergencyVideo,
                new faceapi.TinyFaceDetectorOptions({
                    inputSize: 416,
                    scoreThreshold: 0.5
                })
            );

            if (!emergencyCameraRunning) return;

            emergencyCanvas.width = width;
            emergencyCanvas.height = height;

            const resizedDetections = faceapi.resizeResults(
                detections,
                { width, height }
            );

            const context = emergencyCanvas.getContext("2d");

            context.clearRect(0, 0, width, height);

            faceapi.draw.drawDetections(
                emergencyCanvas,
                resizedDetections
            );

            const count = detections.length;

if (emergencyFaceCount) {
    emergencyFaceCount.textContent = count;
}

if (cameraFacesSummary) {
    cameraFacesSummary.textContent = count;
}

emergencyDetectionStatus.textContent =
    count === 0
        ? "No faces detected."
        : `${count} face${count === 1 ? "" : "s"} detected in this frame.`;

        } catch (error) {
            console.error("Emergency face detection error:", error);

            emergencyDetectionStatus.textContent =
                "Face detection encountered an error.";
        } finally {
            emergencyDetectionBusy = false;

            if (emergencyCameraRunning) {
                emergencyDetectionFrame =
                    requestAnimationFrame(detectEmergencyFaces);
            }
        }
    }

    async function startEmergencyCamera() {
        if (!emergencyVideo || !emergencyCanvas) return;

        if (!navigator.mediaDevices?.getUserMedia) {
            emergencyCameraStatus.textContent =
                "Camera access is not supported by this browser.";
            return;
        }

        startEmergencyCameraButton.disabled = true;
        emergencyCameraStatus.textContent = "Starting camera...";

        try {
            emergencyCameraStream =
                await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: "user" },
                    audio: false
                });

            emergencyVideo.srcObject = emergencyCameraStream;

            await emergencyVideo.play();

            emergencyCameraRunning = true;
            stopEmergencyCameraButton.disabled = false;

            emergencyCameraStatus.textContent =
                "Camera is running.";

            await loadEmergencyFaceModel();

            emergencyDetectionStatus.textContent =
                "Looking for multiple faces...";

            detectEmergencyFaces();

        } catch (error) {
            console.error("Emergency camera error:", error);

            if (emergencyCameraStream) {
                emergencyCameraStream.getTracks().forEach(
                    track => track.stop()
                );
                emergencyCameraStream = null;
            }

            emergencyCameraRunning = false;
            emergencyVideo.srcObject = null;

            startEmergencyCameraButton.disabled = false;
            stopEmergencyCameraButton.disabled = true;

            emergencyCameraStatus.textContent =
                "Could not start face detection. Check camera permissions and model files.";

            emergencyDetectionStatus.textContent =
                error.message || "Face detection could not be initialized.";
        }
    }

    function stopEmergencyCamera() {
        emergencyCameraRunning = false;

        if (emergencyDetectionFrame !== null) {
            cancelAnimationFrame(emergencyDetectionFrame);
            emergencyDetectionFrame = null;
        }

        if (emergencyCameraStream) {
            emergencyCameraStream.getTracks().forEach(
                track => track.stop()
            );
            emergencyCameraStream = null;
        }

        if (emergencyVideo) {
            emergencyVideo.pause();
            emergencyVideo.srcObject = null;
        }

        if (emergencyCanvas) {
            const context = emergencyCanvas.getContext("2d");

            context.clearRect(
                0,
                0,
                emergencyCanvas.width,
                emergencyCanvas.height
            );
        }

        startEmergencyCameraButton.disabled = false;
        stopEmergencyCameraButton.disabled = true;

        emergencyCameraStatus.textContent = "Camera is stopped.";
emergencyDetectionStatus.textContent = "No faces detected yet.";

if (emergencyFaceCount) {
    emergencyFaceCount.textContent = "0";
}


if (cameraFacesSummary) {
    cameraFacesSummary.textContent = "0";
}
    }
    if (startEmergencyCameraButton) {
        startEmergencyCameraButton.addEventListener(
            "click",
            startEmergencyCamera
        );
    }

    if (stopEmergencyCameraButton) {
        stopEmergencyCameraButton.addEventListener(
            "click",
            stopEmergencyCamera
        );
    }

    window.addEventListener("beforeunload", stopEmergencyCamera);

    loadStudents();
})();
