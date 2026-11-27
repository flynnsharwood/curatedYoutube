const { pool, initSchema } = require("../lib/db");

initSchema()
    .then(() => console.log("Schema applied."))
    .catch(err => {
        console.error(err.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
