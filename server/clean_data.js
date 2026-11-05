const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
require('dotenv').config();

async function cleanData() {
    console.log('--- Iniciando limpieza de datos de prueba ---');

    // 1. Limpiar fotos subidas en server/uploads (manteniendo .gitkeep)
    const uploadsDir = path.resolve(__dirname, 'uploads');
    let deletedPhotos = 0;
    if (fs.existsSync(uploadsDir)) {
        const files = fs.readdirSync(uploadsDir);
        for (const file of files) {
            if (file !== '.gitkeep') {
                try {
                    fs.unlinkSync(path.join(uploadsDir, file));
                    deletedPhotos++;
                } catch (e) {
                    console.error(`Error al eliminar archivo ${file}:`, e.message);
                }
            }
        }
    }
    console.log(`[Uploads] ${deletedPhotos} archivo(s) de evidencia/fotos eliminados.`);

    // 2. Limpiar base SQLite
    const sqlitePath = path.resolve(__dirname, 'escombrera.sqlite');
    if (fs.existsSync(sqlitePath)) {
        await new Promise((resolve, reject) => {
            const db = new sqlite3.Database(sqlitePath, (err) => {
                if (err) return reject(err);
            });

            db.serialize(() => {
                db.run('DELETE FROM movimientos', function(err) {
                    if (err) {
                        console.error('[SQLite] Error al vaciar movimientos:', err.message);
                    } else {
                        console.log(`[SQLite] Tabla "movimientos" vaciada (${this.changes} registros eliminados).`);
                    }
                });

                db.run('DELETE FROM sqlite_sequence WHERE name = ?', ['movimientos'], function(err) {
                    if (!err) {
                        console.log('[SQLite] Contador autoincremental de "movimientos" reiniciado a 1.');
                    }
                });

                db.run('UPDATE sqlite_sequence SET seq = (SELECT COALESCE(MAX(id), 0) FROM entidades) WHERE name = ?', ['entidades']);
                db.run('UPDATE sqlite_sequence SET seq = (SELECT COALESCE(MAX(id), 0) FROM categorias) WHERE name = ?', ['categorias']);

                db.close((err) => {
                    if (err) reject(err);
                    else resolve();
                });
            });
        });
    }

    // 3. Limpiar base MySQL si estuviera configurada y accesible
    const useMySQL = process.env.DB_HOST || process.env.MYSQL_HOST;
    if (useMySQL) {
        try {
            const mysql = require('mysql2/promise');
            const connection = await mysql.createConnection({
                host: process.env.DB_HOST || 'localhost',
                user: process.env.DB_USER || 'root',
                password: process.env.DB_PASSWORD || '',
                database: process.env.DB_NAME || 'escombrera-dev'
            });

            await connection.query('TRUNCATE TABLE movimientos');
            console.log('[MySQL] Tabla "movimientos" truncada exitosamente.');
            await connection.end();
        } catch (err) {
            console.log('[MySQL] No se pudo conectar a MySQL (o no está activo):', err.message);
        }
    }

    console.log('--- Limpieza de datos completada exitosamente ---');
}

cleanData().catch(err => {
    console.error('Error durante la limpieza:', err);
    process.exit(1);
});

