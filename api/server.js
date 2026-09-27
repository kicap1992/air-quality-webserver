const express = require("express");
const mysql = require("mysql2/promise");
const axios = require('axios');

const app = express();
const PORT = 3000;
app.use(express.json());

// ============================
// DB CONFIG
// ============================
const dbConfig = {
  host: "db",
  user: "leman",
  password: "leman123",
  database: "air_quality",
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
};

let db;

// ============================
// CREATE POOL + RETRY
// ============================
async function connectDB() {
  try {
    db = mysql.createPool(dbConfig);

    // Test the pool by getting a connection
    const conn = await db.getConnection();
    console.log("✅ Connected to MariaDB");
    conn.release();
  } catch (err) {
    console.error("❌ DB connection failed:", err.message);
    console.log("🔄 Retrying in 5 seconds...");
    setTimeout(connectDB, 5000);
  }
}

connectDB();

// ============================
// ROOT CHECK
// ============================
app.get("/", (req, res) => {
  res.send("API is running 🚀");
});

// ============================
// GET LATEST DATA
// ============================
app.get("/data", async (req, res) => {
  try {
    const [results] = await db.query(`
      SELECT * FROM air_data
      ORDER BY updated_at DESC
      LIMIT 1
    `);
    res.json(results[0] || {});
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "DB error" });
  }
});

// ============================
// INSERT + UPDATE (ESP32 ENDPOINT)
// ============================
app.get("/update", async (req, res) => {
  const { co2, co, bz, aq, id, lat, lng } = req.query;

  console.log(`Received data: co2=${co2}, co=${co}, bz=${bz}, aq=${aq}, id=${id}, lat=${lat}, lng=${lng}`);

  // Only co2, co, bz, aq, id are strictly required
  if (!co2 || !co || !bz || !aq || !id) {
    return res.status(400).json({
      error: "Parameter wajib: co2, co, bz, aq, id"
    });
  }

  try {
    // ---- 1. Insert sensor reading ----
    const insertSql = `
      INSERT INTO air_data (co2, co, bz, aq, id)
      VALUES (?, ?, ?, ?, ?)
    `;
    await db.query(insertSql, [
      Number(co2),
      Number(co),
      Number(bz),
      Number(aq),
      String(id)
    ]);

    // ---- 2. Reverse geocode (only if GPS has fix) ----
    let displayName = "Unknown Location";
    let parsedLat = null;
    let parsedLng = null;

    if (lat && lng && lat !== "-" && lng !== "-") {
      parsedLat = Number(lat);
      parsedLng = Number(lng);

      if (!isNaN(parsedLat) && !isNaN(parsedLng) &&
          parsedLat >= -90 && parsedLat <= 90 &&
          parsedLng >= -180 && parsedLng <= 180) {

        try {
          const url = `https://nominatim.openstreetmap.org/reverse?lat=${parsedLat}&lon=${parsedLng}&format=json`;
          const response = await axios.get(url, {
            headers: {
              'User-Agent': 'Kicap Karan (mail@kicap-karan.com)'
            }
          });

          if (response.data && response.data.display_name) {
            displayName = response.data.display_name;
          }
        } catch (geoErr) {
          console.error('Geocoding error:', geoErr.message);
        }

        // ---- Update alamat_data with coordinates ----
        if (displayName !== "Unknown Location") {
          await db.query(
            `UPDATE alamat_data SET lat = ?, lng = ?, alamat = ? WHERE id = ?`,
            [parsedLat, parsedLng, displayName, id]
          );
        } else {
          await db.query(
            `UPDATE alamat_data SET lat = ?, lng = ? WHERE id = ?`,
            [parsedLat, parsedLng, id]
          );
        }
      }
    }

    res.json({
      message: "Data inserted successfully",
      data: {
        co2, co, bz, aq, id,
        lat: parsedLat,
        lng: parsedLng,
        displayName
      }
    });

  } catch (err) {
    console.error('Update error:', err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ============================
// GET SENSOR DATA (LATEST)
// ============================
app.get("/sensordata/:id", async (req, res) => {
  const sensorId = req.params.id;

  try {
    const [results] = await db.query(`
      SELECT 
        air_data.co2,
        air_data.co,
        air_data.bz,
        air_data.aq,
        alamat_data.lat,
        alamat_data.lng,
        air_data.updated_at,
        alamat_data.alamat AS alamat
      FROM air_data
      JOIN alamat_data ON alamat_data.id = air_data.id
      WHERE air_data.id = ?
      ORDER BY air_data.updated_at DESC
      LIMIT 1
    `, [sensorId]);

    if (results.length === 0) {
      return res.status(404).json({ error: "Sensor not found" });
    }
    res.json(results[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "DB error" });
  }
});

// ============================
// GET SENSOR DATA (ALL - LAST 10)
// ============================
app.get("/sensordataall/:id", async (req, res) => {
  const sensorId = req.params.id;

  try {
    const [results] = await db.query(`
      SELECT 
        air_data.co2,
        air_data.co,
        air_data.bz,
        air_data.aq,
        air_data.updated_at,
        alamat_data.alamat AS alamat
      FROM air_data
      JOIN alamat_data ON alamat_data.id = air_data.id
      WHERE air_data.id = ?
      ORDER BY air_data.updated_at DESC
      LIMIT 10
    `, [sensorId]);

    if (results.length === 0) {
      return res.status(404).json({ error: "Sensor not found" });
    }
    res.json(results);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "DB error" });
  }
});

// ============================
// GET ALL ACTIVE SENSORS
// ============================
app.get("/sensors", async (req, res) => {
  try {
    const [results] = await db.query(
      `SELECT * FROM alamat_data WHERE status = 1 ORDER BY id ASC`
    );
    res.json(results);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "DB error" });
  }
});

// ============================
// ADD SENSOR
// ============================
app.post("/addSensor", async (req, res) => {
  const { id } = req.body;

  if (!id) {
    return res.status(400).json({ error: "Sensor ID is required" });
  }
  if (isNaN(id)) {
    return res.status(400).json({ error: "Sensor ID must be numeric" });
  }

  try {
    // Check if ID exists
    const [checkResults] = await db.query(
      `SELECT id FROM alamat_data WHERE id = ?`, [id]
    );

    if (checkResults.length === 0) {
      return res.status(400).json({
        error: "Sensor ID not found in alamat_data table"
      });
    }

    // Activate sensor
    await db.query(
      `UPDATE alamat_data SET status = 1 WHERE id = ?`, [id]
    );

    console.log(`Sensor with ID ${id} added successfully.`);
    res.json({ message: "Sensor added successfully", id });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "DB error" });
  }
});

// ============================
// GET HISTORY (OPTIONAL)
// ============================
app.get("/history", async (req, res) => {
  try {
    const [results] = await db.query(`
      SELECT * FROM air_data
      ORDER BY updated_at DESC
      LIMIT 100
    `);
    res.json(results);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "DB error" });
  }
});

// ============================
// GET INACTIVE SENSORS
// ============================
app.get("/alamat", async (req, res) => {
  try {
    const [results] = await db.query(
      `SELECT * FROM alamat_data WHERE status = 0 ORDER BY id ASC`
    );
    res.json(results);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "DB error" });
  }
});

// ============================
// START SERVER
// ============================
app.listen(PORT, () => {
  console.log(`🚀 API running on port ${PORT}`);
});