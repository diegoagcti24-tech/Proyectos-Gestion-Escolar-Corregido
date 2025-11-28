// server.js o app.js

// 1. Importar módulos necesarios
const express = require('express');
const app = express();
const path = require('path');
const fs = require('fs'); // Módulo para el sistema de archivos (borrar archivos)
const multer = require('multer'); // Módulo para manejar subida de archivos
const session = require('express-session'); // Módulo para sesiones
const bcrypt = require('bcrypt'); // Módulo para cifrar contraseñas
const { MongoClient, ObjectId } = require('mongodb'); 
const port = 3000;

// ----------------------------------------------------------------------
// 2. CONFIGURACIÓN DE MONGODB Y CONEXIÓN
// ----------------------------------------------------------------------
// Usamos la IP local para conectarnos a nuestra base de datos
const url = 'mongodb://127.0.0.1:27017'; 
const client = new MongoClient(url);
const masterDbName = 'sisclientes_master'; 
// Renombramos la colección para que contenga bases de datos lógicas y sus tablas
const logicalDatabasesCollectionName = 'logical_databases'; 
const usersCollectionName = 'users'; // Colección para usuarios

let db; // Aquí guardamos la conexión activa
const defaultAdmin = { 
    username: 'admin', 
    password: 'password123', // ¡Cambia esta en un entorno real!
    role: 'admin' 
};

async function connectToMongo() {
    try {
        await client.connect();
        db = client.db(masterDbName);
        console.log("✅ Conexión a MongoDB establecida.");
        
        // Aseguramos que la colección maestra de bases de datos lógicas exista
        await db.collection(logicalDatabasesCollectionName).createIndex({ name: 1 }, { unique: true }).catch(() => {});

        // ----------------------------------------------------------------------
        // 3. INICIALIZACIÓN DE USUARIO ADMINISTRADOR (por defecto)
        // ----------------------------------------------------------------------
        const usersCollection = db.collection(usersCollectionName);
        
        // Creamos índice único en el campo username
        await usersCollection.createIndex({ username: 1 }, { unique: true }).catch(() => {});

        // Verificar si el administrador por defecto ya existe
        const existingAdmin = await usersCollection.findOne({ username: defaultAdmin.username });

        if (!existingAdmin) {
            // Ciframos la contraseña antes de guardarla (¡seguridad!)
            const hashedPassword = await bcrypt.hash(defaultAdmin.password, 10);
            await usersCollection.insertOne({
                username: defaultAdmin.username,
                password: hashedPassword,
                role: defaultAdmin.role
            });
            console.log("⭐ Usuario administrador por defecto creado.");
            console.log(`Usuario: ${defaultAdmin.username}, Contraseña: ${defaultAdmin.password}`);
        }
        
    } catch (err) {
        console.error("❌ Error conectando a MongoDB:", err);
        console.error("Asegúrate de que MongoDB Compass/Server esté corriendo en el puerto 27017.");
        process.exit(1); 
    }
}

connectToMongo();

// ----------------------------------------------------------------------
// 4. CONFIGURACIÓN DE MIDDLEWARES Y SESIONES
// ----------------------------------------------------------------------

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'templates'));

// Directorio para guardar archivos subidos
const UPLOADS_DIR = path.join(__dirname, 'static', 'uploads'); 
if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true }); 
}

// Configuración de Sesión
app.use(session({
    secret: 'mi_secreto_super_seguro_123', // Clave secreta para firmar la cookie de sesión
    resave: false, // Evita guardar la sesión si no ha cambiado
    saveUninitialized: false, // Evita crear sesiones para usuarios no autenticados
    cookie: { maxAge: 1000 * 60 * 60 * 24 } // 24 horas
}));

// Servimos archivos estáticos
app.use(express.static(path.join(__dirname, 'static')));
// Para leer datos de formularios
app.use(express.urlencoded({ extended: true })); 
// Para leer JSON (si se usa)
app.use(express.json());
app.use('/static', express.static(path.join(__dirname, 'static')));


// ----------------------------------------------------------------------
// 5. CONFIGURACIÓN DE MULTER Y FUNCIONES AUXILIARES 
// ----------------------------------------------------------------------
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOADS_DIR);
    },
    filename: (req, file, cb) => {
        // Genera un nombre único para el archivo (timestamp + nombre original)
        cb(null, Date.now() + '-' + file.originalname);
    }
});

const upload = multer({ storage: storage }).single('photo');


// Función auxiliar para eliminar archivos físicos
function deleteFile(filename) {
    if (!filename) return;
    const filePath = path.join(UPLOADS_DIR, filename);
    fs.unlink(filePath, (err) => {
        if (err && err.code !== 'ENOENT') { // ENOENT significa "Archivo no existe"
            console.error(`Error al eliminar archivo físico ${filename}:`, err);
        } else if (!err) {
            console.log(`Archivo físico ${filename} eliminado con éxito.`);
        }
    });
}

/**
 * Función auxiliar para obtener las columnas de una colección de MongoDB.
 * @param {string} collectionName El nombre de la colección (tabla).
 * @returns {Promise<Array<string>>} Un array de nombres de columnas.
 */
async function getColumnsFromCollection(collectionName) {
    try {
        const sampleDocument = await db.collection(collectionName).findOne({});
        
        let columns = [];
        if (sampleDocument) {
            // Obtenemos todas las claves del primer documento, menos el _id
            columns = Object.keys(sampleDocument).filter(key => key !== '_id');
        }
        
        const photoColumnName = 'photo_filename';
        if (!columns.includes(photoColumnName)) {
            columns.push(photoColumnName);
        }

        // Filtramos las columnas, excluyendo 'photo_filename' en el retorno
        // (ya que se maneja separadamente en los formularios, pero debe ser una columna válida)
        return columns.filter(key => key !== 'photo_filename'); 
        
    } catch (error) {
        console.error(`Error al obtener columnas de ${collectionName}:`, error);
        return [];
    }
}


// ----------------------------------------------------------------------
// 6. MIDDLEWARES DE AUTENTICACIÓN Y AUTORIZACIÓN
// ----------------------------------------------------------------------

// Middleware para verificar si el usuario está logueado
function isAuthenticated(req, res, next) {
    if (req.session.user) {
        next(); // El usuario está autenticado, continuar
    } else {
        res.redirect('/login?message=' + encodeURIComponent('Debes iniciar sesión para acceder.'));
    }
}

// Middleware para verificar si el usuario es administrador
function isAdmin(req, res, next) {
    if (req.session.user && req.session.user.role === 'admin') {
        next(); // El usuario es admin, continuar
    } else {
        res.status(403).send('Acceso Denegado. Se requieren permisos de Administrador.');
    }
}


// ----------------------------------------------------------------------
// 7. RUTAS DE AUTENTICACIÓN
// ----------------------------------------------------------------------

// RUTA GET: Mostrar formulario de Login
app.get('/login', (req, res) => {
    // Si ya está logueado, redirigir a la principal
    if (req.session.user) {
        return res.redirect('/');
    }
    res.render('login.ejs', { 
        message: req.query.message || '',
        db_name: '', // Datos vacíos para la plantilla de login
        table_name: ''
    });
});

// RUTA POST: Procesar Login
app.post('/login', async (req, res) => {
    const { username, password } = req.body;

    try {
        // 1. Buscar usuario en la colección 'users'
        const user = await db.collection(usersCollectionName).findOne({ username });

        if (!user) {
            return res.redirect('/login?message=' + encodeURIComponent('Usuario o contraseña incorrectos.'));
        }

        // 2. Comparar la contraseña con el hash cifrado
        const isMatch = await bcrypt.compare(password, user.password);

        if (isMatch) {
            // 3. Crear sesión si las credenciales son correctas
            req.session.user = {
                id: user._id.toHexString(), 
                username: user.username,
                role: user.role // Guardamos el rol para la autorización
            };
            res.redirect('/');
        } else {
            res.redirect('/login?message=' + encodeURIComponent('Usuario o contraseña incorrectos.'));
        }

    } catch (error) {
        console.error('Error durante el login:', error);
        res.redirect('/login?message=' + encodeURIComponent('Error interno del servidor.'));
    }
});

// RUTA GET: Cerrar Sesión
app.get('/logout', (req, res) => {
    req.session.destroy(err => {
        if (err) {
            console.error('Error al cerrar sesión:', err);
            return res.status(500).send('Error al cerrar sesión.');
        }
        // Redirigir al login
        res.redirect('/login?message=' + encodeURIComponent('Sesión cerrada con éxito.'));
    });
});


// ----------------------------------------------------------------------
// 8. RUTAS PROTEGIDAS CON MIDDLEWARE
// ----------------------------------------------------------------------

// Añadimos el objeto de sesión a todas las rutas para usarlos en EJS
app.use((req, res, next) => {
    res.locals.logged_in = !!req.session.user;
    res.locals.user = req.session.user || {};
    next();
});

// Ruta: / (Página principal) - No requiere login, pero muestra contenido diferente si lo hay.
app.get('/', (req, res) => {
    res.render('index.ejs');
});

app.get('/manual', (req, res) => {
    
    const filePath = path.join(__dirname, 'static', 'Manual_de_Usuario.pdf');

    if (fs.existsSync(filePath)) {
        res.sendFile(filePath); 
    } else {
        res.status(404).send("Error: Manual de Usuario no encontrado.");
    }
});

// ----------------------------------------------------------------------
// RUTA: CONTACTOS (Requiere autenticación) 
// ----------------------------------------------------------------------

// Datos estáticos del equipo de desarrollo para contacts.ejs
const programmerData = [
    {
        name: "Diego Aaron Garcia Casillas",
        role: "Desarrollador Backend Principal",
        email: "dev1@ejemplo.com",
        
    },
    {
        name: "Eduardo Gomez Escobar",
        role: "Desarrollador Backend",
        email: "dev2@ejemplo.com",
    },
    {
        name: "Luis Angel Lopez Cruz",
        role: "Desarrollador Frontend y UI/UX",
        email: "dev3@ejemplo.com",
    }
    
];

// RUTA GET: Mostrar la página de contactos
app.get('/contacts', isAuthenticated, (req, res) => {
    try {
        res.render('contacts.ejs', {
            user: req.user, 
            programmers: programmerData 
        });
    } catch (error) {
        console.error("Error al cargar la página de contactos:", error);
        res.status(500).send("Error interno del servidor al cargar la página de contactos.");
    }
});
// ----------------------------------------------------------------------


// ----------------------------------------------------------------------
// RUTAS: GESTIÓN DE BASES DE DATOS (Requiere Admin)
// ----------------------------------------------------------------------

// RUTA GET: Listar Bases de Datos (Solo Admin)
app.get('/databases', isAuthenticated, isAdmin, async (req, res) => {
    try {
        const dbList = await db.collection(logicalDatabasesCollectionName).find({}).toArray();
        
        const databases = dbList.map(doc => ({
            Database: doc.name, 
            id: doc._id.toHexString()
        }));

        res.render('databases.ejs', { 
            databases: databases,
            error: req.query.error 
        });
    } catch (error) {
        console.error('Error al listar bases de datos (Mongo):', error);
        res.status(500).send('Error interno del servidor.');
    }
});

// RUTA POST: Crear nueva Base de Datos (Solo Admin)
app.post('/create_database', isAuthenticated, isAdmin, async (req, res) => {
    const dbName = req.body.db_name;
    if (!dbName) {
        return res.redirect('/databases');
    }

    try {
        await db.collection(logicalDatabasesCollectionName).insertOne({ name: dbName, tables: [] });
        res.redirect('/databases'); 
    } catch (error) {
        if (error.code === 11000) { 
            return res.redirect(`/databases?error=${encodeURIComponent('La base de datos ya existe.')}`);
        }
        console.error(`Error al crear DB ${dbName} (Mongo):`, error);
        res.redirect(`/databases?error=${encodeURIComponent('Error al crear la base de datos.')}`);
    }
});

// RUTA POST: Renombrar Base de Datos (Solo Admin)
app.post('/rename_database/:old_db_name', isAuthenticated, isAdmin, async (req, res) => {
    const { old_db_name } = req.params;
    const newDbName = req.body.new_db_name;

    if (!newDbName || newDbName.trim() === old_db_name) {
        return res.redirect(`/databases?error=${encodeURIComponent('El nuevo nombre no es válido o es el mismo.')}`);
    }

    try {
        // 1. Verificar si el nuevo nombre ya existe
        const exists = await db.collection(logicalDatabasesCollectionName).findOne({ name: newDbName });
        if (exists) {
            return res.redirect(`/databases?error=${encodeURIComponent('El nombre de base de datos ya está en uso.')}`);
        }

        // 2. Actualizar el nombre en la colección de bases de datos lógicas
        const result = await db.collection(logicalDatabasesCollectionName).updateOne(
            { name: old_db_name },
            { $set: { name: newDbName } }
        );

        if (result.matchedCount === 0) {
            return res.redirect(`/databases?error=${encodeURIComponent('Base de datos no encontrada para renombrar.')}`);
        }

        res.redirect('/databases'); 
    } catch (error) {
        console.error(`Error al renombrar DB ${old_db_name} a ${newDbName}:`, error);
        res.redirect(`/databases?error=${encodeURIComponent('Error al renombrar la base de datos.')}`);
    }
});


// RUTA POST: Eliminar una base de datos (Solo Admin)
app.post('/delete_database/:db_id', isAuthenticated, isAdmin, async (req, res) => {
    const dbId = req.params.db_id;
    
    if (!ObjectId.isValid(dbId)) {
        return res.status(400).send('Error: ID de Base de Datos inválido.');
    }

    try {
        const dbInfo = await db.collection(logicalDatabasesCollectionName).findOne({ _id: new ObjectId(dbId) });

        if (dbInfo && dbInfo.tables) {
            for (const table of dbInfo.tables) {
                // Borrar archivos físicos de todos los documentos antes de eliminar la colección
                const records = await db.collection(table.collection_name).find({}).toArray();
                records.forEach(doc => {
                    if (doc.photo_filename) {
                        deleteFile(doc.photo_filename);
                    }
                });
                // Eliminar la colección de MongoDB
                await db.collection(table.collection_name).drop().catch(() => {});
            }
        }
        
        await db.collection(logicalDatabasesCollectionName).deleteOne({ _id: new ObjectId(dbId) });
        
        res.redirect('/databases');
    } catch (error) {
        console.error(`Error al eliminar DB ID ${dbId} (Mongo):`, error);
        res.redirect(`/databases?error=${encodeURIComponent('Error al eliminar la base de datos.')}`);
    }
});

// ----------------------------------------------------------------------
// RUTAS: GESTIÓN DE TABLAS Y ESTRUCTURA (Requiere Admin)
// ----------------------------------------------------------------------

// RUTA GET: Mostrar Tablas/Colecciones (Solo Admin)
app.get('/databases/:db_id', isAuthenticated, isAdmin, async (req, res) => {
    const dbId = req.params.db_id;
    
    
    if (!ObjectId.isValid(dbId)) {
        return res.status(400).send('Error: ID de Base de Datos inválido.');
    }
    
    try {
        const dbInfo = await db.collection(logicalDatabasesCollectionName).findOne({ _id: new ObjectId(dbId) });

        if (!dbInfo) {
            return res.status(404).send('Base de Datos Lógica no encontrada.');
        }

        res.render('tables.ejs', {
            db_id: dbId,
            db_name: dbInfo.name,
            tables: dbInfo.tables || [], 
            error: req.query.error_table 
        });
    } catch (error) {
        console.error('Error al listar colecciones (tablas simuladas):', error);
        res.status(500).send('Error interno del servidor.');
    }
});


// RUTA POST: Crear Nueva Tabla (Colección) (Solo Admin)
app.post('/databases/:db_id/create_table', isAuthenticated, isAdmin, async (req, res) => {
    const dbId = req.params.db_id; 
    const tableName = req.body.table_name;
    // Creamos un nombre único en Mongo para la colección
    const collectionName = `${dbId}_${tableName.replace(/\s/g, '_')}_${Date.now()}`; 
    
    const columns = req.body.column_name ? Array.isArray(req.body.column_name) ? req.body.column_name : [req.body.column_name] : [];
    
    if (!tableName) {
        return res.redirect(`/databases/${dbId}?error_table=${encodeURIComponent('El nombre de la tabla no puede estar vacío.')}`);
    }
    
    if (!ObjectId.isValid(dbId)) {
        return res.status(400).send('Error: ID de Base de Datos inválido.');
    }

    try {
        const dbInfo = await db.collection(logicalDatabasesCollectionName).findOne({ _id: new ObjectId(dbId) });
        if (dbInfo && dbInfo.tables.some(t => t.display_name === tableName)) {
            return res.redirect(`/databases/${dbId}?error_table=${encodeURIComponent('Una tabla con ese nombre ya existe en esta DB.')}`);
        }

        // 1. Crear documento de ejemplo con columnas
        const initialDocument = {};
        // Solo incluimos columnas que no son 'photo_filename' en el documento inicial
        columns.forEach(col => {
            if (col.trim() && col.trim() !== 'photo_filename') initialDocument[col.trim()] = ''; 
        });
        initialDocument['photo_filename'] = null; // Siempre incluimos el campo de la foto

        // 2. Crear la colección en Mongo (con un documento inicial si hay campos, si no, solo crea la colección)
        if (Object.keys(initialDocument).length > 1) { // Más de 1 significa que hay columnas además de photo_filename
            await db.collection(collectionName).insertOne(initialDocument);
        } else {
             await db.createCollection(collectionName);
        }

        // 3. Actualizar la DB lógica con la nueva tabla
        await db.collection(logicalDatabasesCollectionName).updateOne(
            { _id: new ObjectId(dbId) },
            { $push: { 
                tables: { 
                    collection_name: collectionName,
                    display_name: tableName 
                } 
            } }
        );

        res.redirect(`/databases/${dbId}`); 
    } catch (error) {
        console.error(`Error al crear tabla ${tableName} en DB ${dbId} (Mongo):`, error);
        res.redirect(`/databases/${dbId}?error_table=${encodeURIComponent('Error al crear la colección (tabla).')}`);
    }
});


// ----------------------------------------------------------------------
// RUTA GET: Mostrar formulario para gestionar columnas de una tabla (Solo Admin) 
// ----------------------------------------------------------------------
app.get('/databases/:db_id/:collection_name/manage_structure', isAuthenticated, isAdmin, async (req, res) => {
    const { db_id, collection_name } = req.params;

   
    if (!ObjectId.isValid(db_id)) {
        return res.status(400).send('Error: ID de Base de Datos inválido.');
    }
    
    try {
        const dbInfo = await db.collection(logicalDatabasesCollectionName).findOne({ _id: new ObjectId(db_id) });
        
        const tableInfo = dbInfo?.tables.find(t => t.collection_name === collection_name);

        if (!tableInfo) {
            return res.status(404).send('Tabla no encontrada.');
        }

        const currentColumns = await getColumnsFromCollection(collection_name);

        res.render('manage_structure.ejs', {
            db_id: db_id,
            db_name: dbInfo.name,
            table_name: tableInfo.display_name,
            collection_name: collection_name,
            columns: currentColumns,
            error: req.query.error || '' 
        });

    } catch (error) {
        console.error(`Error al cargar la estructura de la tabla ${collection_name}:`, error);
        res.status(500).send(`Error al cargar la estructura de la tabla: ${error.message}`);
    }
});


// RUTA POST: Procesar la gestión de columnas y renombrar la tabla (Solo Admin)
app.post('/databases/:db_id/:collection_name/manage_structure', isAuthenticated, isAdmin, async (req, res) => {
    const { db_id, collection_name } = req.params;
   
    const newColumns = req.body.column_name || [];
    const columnsToKeep = Array.isArray(newColumns) ? newColumns.filter(c => c.trim() !== '' && c.trim() !== 'photo_filename') : [newColumns].filter(c => c.trim() !== '' && c.trim() !== 'photo_filename');
    
    
    if (!ObjectId.isValid(db_id)) {
        return res.status(400).send('Error: ID de Base de Datos inválido.');
    }
    
    try {
        // Obtenemos las columnas actuales excluyendo 'photo_filename'
        const currentColumns = await getColumnsFromCollection(collection_name);
        const columnsToAdd = columnsToKeep.filter(col => !currentColumns.includes(col));
        const columnsToDrop = currentColumns.filter(col => !columnsToKeep.includes(col));

        let updateOperations = {};
        
        // 1. Añadir nuevas columnas (establecer el valor a vacío en todos los documentos)
        if (columnsToAdd.length > 0) {
            const setFields = {};
            columnsToAdd.forEach(col => setFields[col] = ''); 
            updateOperations['$set'] = setFields;
        }

        // 2. Eliminar columnas (quitar el campo de todos los documentos)
        if (columnsToDrop.length > 0) {
            const unsetFields = {};
            // El valor no importa, solo la existencia de la clave
            columnsToDrop.forEach(col => unsetFields[col] = ''); 
            updateOperations['$unset'] = unsetFields;
        }
        
        // 3. Ejecutar la actualización masiva
        if (Object.keys(updateOperations).length > 0) {
            // Nota: updateMany requiere una estructura $set o $unset, no un solo $update
            await db.collection(collection_name).updateMany({}, updateOperations);
        }

        // 4. Renombrar tabla (si se envía) - Actualiza solo el display_name
        const newTableName = req.body.new_table_name;
        const dbInfo = await db.collection(logicalDatabasesCollectionName).findOne({ _id: new ObjectId(db_id) });
        const tableIndex = dbInfo.tables.findIndex(t => t.collection_name === collection_name);

        if (newTableName && tableIndex !== -1 && newTableName.trim() !== dbInfo.tables[tableIndex].display_name) {
             // Verificar si el nuevo nombre ya existe en esta DB lógica (excluyendo la tabla actual)
            const exists = dbInfo.tables.some((t, index) => t.display_name === newTableName && index !== tableIndex);
            if (exists) {
                
                return res.redirect(`/databases/${db_id}/${collection_name}/manage_structure?error=${encodeURIComponent('El nombre de la tabla ya existe en esta DB.')}`);
            }

            const updateField = `tables.${tableIndex}.display_name`;
            await db.collection(logicalDatabasesCollectionName).updateOne(
                { _id: new ObjectId(db_id) },
                { $set: { [updateField]: newTableName.trim() } }
            );
        }

        // Redirigir al listado de tablas de la DB
        res.redirect(`/databases/${db_id}`); 

    } catch (error) {
        console.error(`Error al gestionar la estructura de la tabla ${collection_name}:`, error);
        res.status(500).send(`Error al actualizar la estructura de la tabla: ${error.message}`);
    }
});


// ... (Código anterior)

// RUTA POST: Eliminar una tabla (Solo Admin)
app.post('/delete_table/:db_id/:collection_name', isAuthenticated, isAdmin, async (req, res) => {
    const { db_id, collection_name } = req.params; 
    
    
    if (!ObjectId.isValid(db_id)) {
        
        return res.status(400).send('Error: ID de Base de Datos inválido.'); 
    }
    
    try {
        // 1. Borrar archivos físicos y eliminar la colección de MongoDB
        const records = await db.collection(collection_name).find({}).toArray();
        records.forEach(doc => {
            if (doc.photo_filename) {
                deleteFile(doc.photo_filename);
            }
        });
        await db.collection(collection_name).drop();
        
        // 2. Eliminar la referencia a la tabla de la base de datos lógica
        await db.collection(logicalDatabasesCollectionName).updateOne(
            { _id: new ObjectId(db_id) },
            { $pull: { tables: { collection_name: collection_name } } }
        );

        // ✅ CORRECCIÓN CLAVE: Redireccionar al listado de tablas de la DB
        res.redirect(`/databases/${db_id}`);

    } catch (error) {
        if (error.codeName === 'NamespaceNotFound') {
             // Si no existe en Mongo, solo aseguramos borrar la referencia lógica
             await db.collection(logicalDatabasesCollectionName).updateOne(
                { _id: new ObjectId(db_id) },
                { $pull: { tables: { collection_name: collection_name } } }
            );
            // Redirigir incluso si solo borramos la referencia lógica
            return res.redirect(`/databases/${db_id}`);
        }
        console.error(`Error al eliminar colección ${collection_name} (Mongo):`, error);
        // Redirigir con error para que la página de tablas muestre el problema
        res.redirect(`/databases/${db_id}?error_table=${encodeURIComponent('Error al eliminar la colección.')}`);
    }
});


// ----------------------------------------------------------------------
// RUTAS: GESTIÓN DE DATOS (CRUD de Documentos) - Requiere Login 
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
// RUTAS: GESTIÓN DE DATOS (CRUD de Documentos) - Requiere Login 
// ----------------------------------------------------------------------

/**
 * RUTA GET: Mostrar datos de una tabla (show_data.ejs)
 * URL: /databases/:db_id/:collection_name/data
 * Esta ruta está bien, solo la mantengo para el bloque completo.
 */
app.get('/databases/:db_id/:collection_name/data', isAuthenticated, async (req, res) => {
    const { db_id, collection_name } = req.params; 
    
    // Declaración de variables para el ámbito de la función
    let dbInfo = {};
    let tableInfo = {};
    let mappedRecords = [];
    let columns = [];
    
    
    if (!ObjectId.isValid(db_id)) {
        return res.status(400).send('Error: El ID de la Base de Datos es inválido.'); 
    }

    try {
        dbInfo = await db.collection(logicalDatabasesCollectionName).findOne({ _id: new ObjectId(db_id) }); 
        
        if (!dbInfo) {
            return res.status(404).send('Base de Datos Lógica no encontrada.');
        }

        tableInfo = dbInfo.tables.find(t => t.collection_name === collection_name);

        if (!tableInfo) {
            return res.status(404).send('Tabla no encontrada.');
        }
        
        const records = await db.collection(collection_name).find({}).toArray();
        // Obtiene las columnas sin '_id'
        columns = await getColumnsFromCollection(collection_name); 
        
        // Asegurarse que photo_filename esté incluido en la visualización
        const photoColumnName = 'photo_filename';
        if (!columns.includes(photoColumnName)) {
            columns.push(photoColumnName);
        }

        // Definición de mappedRecords
        mappedRecords = records.map(doc => {
            const values = columns.map(col => doc[col] !== undefined ? doc[col] : '');
            return [doc._id.toHexString(), ...values]; 
        });
        
        res.render('show_data.ejs', {
            db_id: db_id,
            db_name: dbInfo.name,
            table_name: tableInfo.display_name,
            collection_name: collection_name,
            columns: ['_id', ...columns], // Se añade _id y luego las columnas
            records: mappedRecords
        });

    } catch (error) {
        console.error(`Error al obtener datos de la colección ${collection_name}:`, error);
        res.status(500).send(`Error al obtener datos de la colección: ${error.message}`);
    }
});


/**
 * RUTA GET: Cargar formulario para agregar un documento/registro (add_data.ejs)
 * URL CORREGIDA: /databases/:db_id/:collection_name/add (más limpia que /add_data)
 * NOTA: Debes cambiar el enlace en show_data.ejs para que apunte a esta URL.
 */
app.get('/databases/:db_id/:collection_name/add', isAuthenticated, async (req, res) => {
    const { db_id, collection_name } = req.params;
    
    if (!ObjectId.isValid(db_id)) {
        return res.status(400).send('Error: El ID de la Base de Datos es inválido.');
    }
    
    try {
        const dbInfo = await db.collection(logicalDatabasesCollectionName).findOne({ _id: new ObjectId(db_id) });
        
        const tableInfo = dbInfo?.tables.find(t => t.collection_name === collection_name);

        if (!dbInfo || !tableInfo) {
            return res.status(404).send('Base de Datos o Tabla no encontrada.');
        }

        // Obtiene las columnas (excluyendo '_id' y 'photo_filename' que se manejan aparte)
        const columns = await getColumnsFromCollection(collection_name);
        
        res.render('add_data.ejs', {
            db_id: db_id,
            db_name: dbInfo.name,
            table_name: tableInfo.display_name,
            collection_name: collection_name,
            columns: columns.filter(c => c !== '_id' && c !== 'photo_filename') 
        });

    } catch (error) {
        console.error('Error al cargar formulario add_data:', error);
        res.status(500).send('Error al cargar el formulario.');
    }
});

/**
 * RUTA POST: Guardar Nuevo Registro (add_data.ejs envía el formulario aquí)
 * URL: /databases/:db_id/:collection_name/add_data
 * Esta ruta es la que te daba el error "ID de Base de Datos es inválido"
 * si el formulario en add_data.ejs usaba db_name en lugar de db_id.
 * Se asume que add_data.ejs ya fue corregido para usar <%= db_id %> en el action.
 */
app.post('/databases/:db_id/:collection_name/add_data', isAuthenticated, upload, async (req, res) => {
    const { db_id, collection_name } = req.params;
    const newRecord = { ...req.body };
    const fileUploaded = req.file;

    
    if (!ObjectId.isValid(db_id)) {
        if (fileUploaded) deleteFile(fileUploaded.filename);
        return res.status(400).send('Error: El ID de la Base de Datos es inválido.'); 
    }
    
    // Manejo de la foto
    if (fileUploaded) {
        newRecord.photo_filename = fileUploaded.filename; // Si hay foto, la guardamos
    } else {
        newRecord.photo_filename = null;
    }
    
    // Limpiamos la variable temporal de Multer del cuerpo de la solicitud
    delete newRecord.photo; 

    try {
        // Obtenemos las columnas para asegurar que solo guardamos las que corresponden
        const validColumns = await getColumnsFromCollection(collection_name);
        const recordToInsert = {};
        
        // Llenamos el objeto a insertar con las columnas válidas 
        for (const key of validColumns) {
            // Se usa el valor del formulario o cadena vacía si no existe
            recordToInsert[key] = newRecord.hasOwnProperty(key) ? newRecord[key] : '';
        }
        
        // Aseguramos que el campo photo_filename se añade correctamente
        recordToInsert.photo_filename = newRecord.photo_filename;


        // Insertamos el nuevo documento
        await db.collection(collection_name).insertOne(recordToInsert);
        res.redirect(`/databases/${db_id}/${collection_name}/data`);

    } catch (error) {
        // Si falla, borramos la foto que acabamos de subir
        if (fileUploaded) {
            deleteFile(fileUploaded.filename);
        }
        console.error('Error al insertar nuevo documento:', error);
        res.status(500).send('Error al guardar el nuevo registro.');
    }
});


/**
 * RUTA GET: Cargar formulario para editar un documento/registro (edit_data.ejs)
 * URL: /databases/:db_id/:collection_name/edit_data/:id
 * NOTA: Esta ruta estaba duplicada, se deja solo una instancia limpia.
 */
app.get('/databases/:db_id/:collection_name/edit_data/:id', isAuthenticated, async (req, res) => {
    const { db_id, collection_name, id } = req.params;
    
    if (!ObjectId.isValid(db_id) || !ObjectId.isValid(id)) {
        return res.status(400).send('Error: Uno o ambos IDs de recurso son inválidos.');
    }

    try {
        const dbInfo = await db.collection(logicalDatabasesCollectionName).findOne({ _id: new ObjectId(db_id) });
        
        const tableInfo = dbInfo?.tables.find(t => t.collection_name === collection_name);
        // Buscamos el documento con el ObjectId
        const document = await db.collection(collection_name).findOne({ _id: new ObjectId(id) });

        if (!dbInfo || !tableInfo || !document) {
            return res.status(404).send('Recurso no encontrado.');
        }

        // Obtiene las columnas para generar los campos del formulario
        const columns = await getColumnsFromCollection(collection_name);

        res.render('edit_data.ejs', {
            db_id: db_id,
            db_name: dbInfo.name,
            table_name: tableInfo.display_name,
            collection_name: collection_name,
            record: document, 
            // Mostramos todas las columnas válidas (sin _id, para que el formulario las use)
            columns: columns 
        });
        
    } catch (error) {
        console.error(`Error al cargar datos para editar el documento ${id}:`, error);
        res.status(500).send(`Error al cargar la información del documento: ${error.message}`);
    }
});

/**
 * RUTA POST: Guardar los cambios del documento/registro
 * URL: /databases/:db_id/:collection_name/edit_data/:id
 * NOTA: Esta ruta estaba duplicada, se deja solo una instancia limpia.
 */
app.post('/databases/:db_id/:collection_name/edit_data/:id', isAuthenticated, upload, async (req, res) => {
    const { db_id, collection_name, id } = req.params;
    
    const fileUploaded = req.file; 
    const updateData = { ...req.body }; 
    
    // 1. VALIDACIÓN DE IDS
    if (!ObjectId.isValid(id) || !ObjectId.isValid(db_id)) {
        if (fileUploaded) {
            deleteFile(fileUploaded.filename);
        }
        return res.status(400).send('Error: Uno o ambos IDs de recurso son inválidos.');
    }
    
    delete updateData._id; 

    let oldDocument;
    let validColumns = []; 
    
    try {
        // Buscamos columnas y el documento actual (para saber si tiene foto vieja)
        validColumns = await getColumnsFromCollection(collection_name);
        oldDocument = await db.collection(collection_name).findOne({ _id: new ObjectId(id) });
        
        if (!oldDocument) {
            if (fileUploaded) deleteFile(fileUploaded.filename);
            return res.status(404).send('Documento no encontrado para actualizar.');
        }

    } catch (fetchError) {
        console.error('Error al buscar documento original:', fetchError);
        if (fileUploaded) deleteFile(fileUploaded.filename);
        return res.status(500).send('Error al obtener el documento original.');
    }


    // 2. MANEJO DE ARCHIVOS (Fotos)
    if (fileUploaded) {
        // Caso A: Se subió una NUEVA foto
        updateData.photo_filename = fileUploaded.filename; 

        if (oldDocument.photo_filename) {
            // Si había una vieja, ¡la borramos!
            console.log(`[INFO] Eliminando archivo antiguo: ${oldDocument.photo_filename}`);
            deleteFile(oldDocument.photo_filename);
        }
        
    } else {
        // Caso B: NO se subió una nueva foto
        if (updateData.delete_photo) {
            // Caso B.1: El usuario marcó "Borrar foto"
            if (oldDocument.photo_filename) {
                console.log(`[INFO] Eliminando archivo por solicitud del usuario: ${oldDocument.photo_filename}`);
                deleteFile(oldDocument.photo_filename);
            }
            updateData.photo_filename = null; // El campo en la DB debe quedar vacío
            
        } else {
            // Caso B.2: Conservamos la foto antigua
            updateData.photo_filename = oldDocument.photo_filename;
        }
        
        // Limpiamos las banderas de control del formulario
        delete updateData.delete_photo; 
        delete updateData.photo; 
    }
    
    // 3. FILTRADO DE DATOS (Solo guardamos las columnas que existen en la tabla)
    const finalUpdateData = {};
    
    // Usamos las columnas válidas obtenidas
    for (const key of validColumns) {
        if (updateData.hasOwnProperty(key)) {
            finalUpdateData[key] = updateData[key];
        } else {
            // Si la columna existe en el esquema pero no se envió, guardamos vacío
            finalUpdateData[key] = ''; 
        }
    }
    
    // Aseguramos que el campo de la foto siempre se guarda correctamente
    if (updateData.hasOwnProperty('photo_filename')) {
        finalUpdateData.photo_filename = updateData.photo_filename;
    }


    // 4. ACTUALIZACIÓN EN MONGODB Y REDIRECCIÓN
    try {
        const result = await db.collection(collection_name).updateOne( 
            { _id: new ObjectId(id) }, 
            { $set: finalUpdateData }      
        );
        
        if (result.matchedCount === 0) {
              console.warn(`Advertencia: No se encontró el documento con ID ${id} para actualizar.`);
        }
        
        res.redirect(`/databases/${db_id}/${collection_name}/data`);

    } catch (error) {
        // Manejo de error si la actualización falla (ej. error de esquema/conexión)
        if (fileUploaded) {
            deleteFile(fileUploaded.filename); // Borramos el nuevo archivo
        }
        console.error(`Error al actualizar el documento ${id} en MongoDB:`, error);
        res.status(500).send(`Error al guardar los cambios en el documento: ${error.message}`);
    }
});

/**
 * RUTA POST: Eliminar un registro/documento
 * URL: /databases/:db_id/:collection_name/delete_data/:id
 * Esta ruta está bien, solo la mantengo para el bloque completo.
 */
app.post('/databases/:db_id/:collection_name/delete_data/:id', isAuthenticated, async (req, res) => {
    const { db_id, collection_name, id } = req.params;
    
    
    if (!ObjectId.isValid(db_id) || !ObjectId.isValid(id)) {
        return res.status(400).send('Error: Uno o ambos IDs de recurso son inválidos.');
    }
    
    try {
        const documentToDelete = await db.collection(collection_name).findOne({ _id: new ObjectId(id) });
        const filename = documentToDelete ? documentToDelete.photo_filename : null;

        await db.collection(collection_name).deleteOne({ _id: new ObjectId(id) });
        
        if (filename) {
            deleteFile(filename); // Borramos el archivo físico
        }

        res.redirect(`/databases/${db_id}/${collection_name}/data`);
    } catch (error) {
        console.error(`Error al eliminar el documento ${id}:`, error);
        res.status(500).send(`Error al eliminar el documento: ${error.message}`);
    }
});


// ----------------------------------------------------------------------
// 9. ARRANQUE DEL SERVIDOR
// ----------------------------------------------------------------------
app.listen(port, () => {
    console.log(`Servidor corriendo en http://localhost:${port}`);
});