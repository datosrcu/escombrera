const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
require('dotenv').config();

const { getDB } = require('./db');

const app = express();
const port = process.env.PORT || 3000;

const AUTH_USER = process.env.AUTH_USER || 'escombrera';
const AUTH_PASS = process.env.AUTH_PASS || 'escombrera2026';
const AUTH_SECRET = process.env.AUTH_SECRET || 'escombrera-municipal-rio-cuarto-2026-clave-interna';
const TOKEN_TTL_MS = 14 * 60 * 60 * 1000; // 14 horas

function safeCompare(a, b) {
    const hashA = crypto.createHash('sha256').update(String(a || '')).digest();
    const hashB = crypto.createHash('sha256').update(String(b || '')).digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

function createAuthToken(usuario) {
    const payload = Buffer.from(JSON.stringify({
        sub: usuario,
        exp: Date.now() + TOKEN_TTL_MS
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
    return `${payload}.${sig}`;
}

function verifyAuthToken(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
    if (!safeCompare(sig, expectedSig)) return null;
    try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (!data || !data.exp || Date.now() > data.exp) return null;
        return data;
    } catch {
        return null;
    }
}

function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const decoded = verifyAuthToken(token);
    if (!decoded) {
        return res.status(401).json({ error: 'Sesión no válida o expirada. Inicia sesión nuevamente.' });
    }
    req.user = { usuario: decoded.sub };
    next();
}

// Carpeta de fotos subidas
const uploadsDir = path.resolve(__dirname, 'uploads');
try {
    if (!fs.existsSync(uploadsDir)) {
        fs.mkdirSync(uploadsDir, { recursive: true });
    }
} catch (err) {
    console.error('[SERVER] Error creando carpeta uploads:', err.message);
}

app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(uploadsDir));

// Servir frontend compilado en producción
app.use(express.static(path.join(__dirname, '../client/dist')));

// Configuración de Multer para fotos
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadsDir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname || '.jpg'));
    }
});

const upload = multer({
    storage: storage,
    limits: { fileSize: 15 * 1024 * 1024 } // Hasta 15MB
});

// Endpoint de estado de salud y diagnóstico
app.get('/api/status', (req, res) => {
    const db = getDB();
    res.json({
        ok: true,
        dbType: db.type,
        timestamp: new Date().toISOString()
    });
});

// Autenticación
app.post('/api/auth/login', (req, res) => {
    const { usuario, password } = req.body || {};
    if (!usuario || !password) {
        return res.status(400).json({ error: 'Debes ingresar usuario y contraseña' });
    }
    const validUser = safeCompare(String(usuario).trim(), AUTH_USER);
    const validPass = safeCompare(String(password), AUTH_PASS);
    if (!validUser || !validPass) {
        return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
    }
    const token = createAuthToken(AUTH_USER);
    res.json({ token, user: { usuario: AUTH_USER } });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ ok: true, user: req.user });
});

// Obtener categorías
app.get('/api/categorias', requireAuth, (req, res) => {
    const db = getDB();
    db.query('SELECT * FROM categorias ORDER BY id ASC', (err, results) => {
        if (err) {
            console.error('[API] Error al obtener categorías:', err);
            return res.status(500).json({ error: 'Error al obtener categorías', details: err.message });
        }
        res.json(results || []);
    });
});

// Obtener entidades por categoría
app.get('/api/entidades/:categoriaId', requireAuth, (req, res) => {
    const db = getDB();
    const catId = req.params.categoriaId;
    db.query('SELECT * FROM entidades WHERE categoria_id = ? ORDER BY nombre ASC', [catId], (err, results) => {
        if (err) {
            console.error('[API] Error al obtener entidades:', err);
            return res.status(500).json({ error: 'Error al obtener entidades', details: err.message });
        }
        res.json(results || []);
    });
});

// Agregar nueva entidad
app.post('/api/entidades', requireAuth, (req, res) => {
    const db = getDB();
    const { categoria_id, nombre } = req.body;
    if (!nombre || !categoria_id) {
        return res.status(400).json({ error: 'Faltan campos requeridos (categoria_id, nombre)' });
    }

    const cleanNombre = nombre.trim().toUpperCase();
    db.query('INSERT INTO entidades (categoria_id, nombre) VALUES (?, ?)', [categoria_id, cleanNombre], (err, result) => {
        if (err) {
            console.error('[API] Error al crear entidad:', err);
            return res.status(500).json({ error: 'Error al crear entidad', details: err.message });
        }
        res.json({ id: result.insertId, categoria_id, nombre: cleanNombre });
    });
});

// Registrar movimiento
app.post('/api/movimientos', requireAuth, (req, res) => {
    upload.single('foto')(req, res, (err) => {
        if (err) {
            console.error('[API] Error multer:', err);
            return res.status(400).json({ error: 'Error procesando archivo de imagen', details: err.message });
        }

        const db = getDB();
        const { entidad_id, tipo_movimiento, material, volumen, vehiculo_tipo } = req.body;
        const foto_path = req.file ? req.file.filename : null;

        const volNum = parseFloat(volumen) || 0;
        const tipoMov = tipo_movimiento || 'Ingreso';
        const mat = material || 'Escombros';
        const vehic = vehiculo_tipo || 'Camión';
        const entId = entidad_id ? parseInt(entidad_id, 10) : null;

        const query = 'INSERT INTO movimientos (entidad_id, tipo_movimiento, material, volumen, vehiculo_tipo, foto_path) VALUES (?, ?, ?, ?, ?, ?)';
        db.query(query, [entId, tipoMov, mat, volNum, vehic, foto_path], (dbErr, result) => {
            if (dbErr) {
                console.error('[API] Error de base de datos:', dbErr);
                return res.status(500).json({ error: 'Error al registrar movimiento en BD', details: dbErr.message });
            }
            res.json({
                message: 'Movimiento registrado con éxito',
                id: result.insertId,
                foto_path
            });
        });
    });
});

// Eliminar un movimiento por ID
app.delete('/api/movimientos/:id', requireAuth, (req, res) => {
    const db = getDB();
    const id = req.params.id;
    db.query('DELETE FROM movimientos WHERE id = ?', [id], (err, result) => {
        if (err) {
            return res.status(500).json({ error: 'Error al eliminar movimiento', details: err.message });
        }
        res.json({ ok: true, message: 'Movimiento eliminado correctamente' });
    });
});

// Dashboard: Resumen del día
app.get('/api/dashboard/hoy', requireAuth, (req, res) => {
    const db = getDB();
    const query = `
        SELECT material, SUM(volumen) as total, COUNT(*) as viajes
        FROM movimientos 
        WHERE DATE(fecha) = CURDATE() AND tipo_movimiento = 'Ingreso'
        GROUP BY material
    `;
    db.query(query, (err, results) => {
        if (err) {
            console.error('[API] Error dashboard hoy:', err);
            return res.status(500).json({ error: 'Error en estadísticas', details: err.message });
        }
        res.json(results || []);
    });
});

// Historial completo (vista rápida operativa)
app.get('/api/movimientos/historial', requireAuth, (req, res) => {
    const db = getDB();
    const query = `
        SELECT m.*, 
               COALESCE(e.nombre, 'Sin especificar') as entidad_nombre, 
               COALESCE(c.nombre, 'General') as categoria_nombre
        FROM movimientos m
        LEFT JOIN entidades e ON m.entidad_id = e.id
        LEFT JOIN categorias c ON e.categoria_id = c.id
        ORDER BY m.fecha DESC
        LIMIT 250
    `;
    db.query(query, (err, results) => {
        if (err) {
            console.error('[API] Error historial:', err);
            return res.status(500).json({ error: 'Error al obtener historial', details: err.message });
        }
        res.json(results || []);
    });
});

// Datos completos para el Tablero de Control (sin límite de registros)
app.get('/api/tablero/datos', (req, res) => {
    const db = getDB();
    const query = `
        SELECT m.id, m.entidad_id, m.tipo_movimiento, m.material, m.volumen,
               m.vehiculo_tipo, m.foto_path, m.fecha,
               COALESCE(e.nombre, 'Sin especificar') as entidad_nombre,
               COALESCE(c.nombre, 'General') as categoria_nombre
        FROM movimientos m
        LEFT JOIN entidades e ON m.entidad_id = e.id
        LEFT JOIN categorias c ON e.categoria_id = c.id
        ORDER BY m.fecha DESC
    `;
    db.query(query, (err, results) => {
        if (err) {
            console.error('[API] Error datos tablero:', err);
            return res.status(500).json({ error: 'Error al obtener datos del tablero', details: err.message });
        }
        res.json(results || []);
    });
});

// Ruta comodín para SPA en producción
app.get('*splat', (req, res) => {
    const clientIndex = path.join(__dirname, '../client/dist/index.html');
    if (fs.existsSync(clientIndex)) {
        res.sendFile(clientIndex);
    } else {
        res.send('Escombrera Municipal API corriendo. Frontend no compilado aún en client/dist.');
    }
});

app.listen(port, () => {
    console.log(`[SERVER] Servidor Escombrera activo en http://localhost:${port}`);
});
