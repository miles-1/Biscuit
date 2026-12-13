module AssnStore

"""
    AssnStore

A `.assn` file is a SQLite database. One table,
`files`, holds what used to be the entries of a zip archive, keyed by the same relative paths
(`master.json`, `annotated/assn_3/0001.png`, ...), so the rest of the code keeps thinking in paths.
A second table, `meta`, holds small key/value facts about the file (`format_version`, `open_by`).

Every write goes through a transaction, so a crash or power loss leaves either the old or the new
state, never a broken file. Connections use `journal_mode=DELETE`, so no lasting `-wal`/`-shm`
sidecar files sit next to the `.assn`; a `-journal` file exists only during a write.

Code that needs real files on disk (Typst, OpenCV, PDF export) uses `export_files` into a scratch
folder, and `import_dir!` to bring results back.
"""

using SQLite
using Dates
using Sockets: gethostname
using ..JsonIO

const DBI = SQLite.DBInterface

export Store, OldAssnFormatError
export open_store, with_store, transaction, create_store_atomically
export read_file, read_json, write_file!, write_json!, has_file, list_files, delete_file!, delete_files!
export import_dir!, export_files
export get_meta, set_meta!, delete_meta!
export is_zip_file, is_in_sync_folder, sync_folder_note
export open_elsewhere_host, claim_open_by!, release_open_by!
export create_archive, JSON_FILES
export BATCHES_FILE, new_batches, read_batches, batch_entries, batch_count, latest_batch
export assn_file_summary

const FORMAT_VERSION = "1"

# Files `create_archive` copies from the json dir into a new store (master.json comes from its
# own path).
const JSON_FILES = (
    "master.json",
    "selection.json",
    "page_elements.json",
    "processed_assn_data.json",
    "batches.json",
)

const OLD_FORMAT_MESSAGE = "This .assn was made by an older version of Biscuit and can't be opened."

struct OldAssnFormatError <: Exception
    path::String
end
Base.showerror(io::IO, e::OldAssnFormatError) = print(io, OLD_FORMAT_MESSAGE, " (", e.path, ")")

mutable struct Store
    path::String
    db::Union{SQLite.DB, Nothing}
    lock::ReentrantLock
    depth::Int
end

Base.isopen(store::Store) = store.db !== nothing
Base.show(io::IO, store::Store) = print(io, "AssnStore.Store(", repr(store.path), isopen(store) ? "" : ", closed", ")")

### Opening and closing ###

const _SQLITE_MAGIC = codeunits("SQLite format 3\0")

function _file_head(path::AbstractString, n::Integer)::Vector{UInt8}
    return open(io -> read(io, n), path, "r")
end

"True when `path` starts with the zip signature `PK\\x03\\x04` (an old-format `.assn`)."
function is_zip_file(path::AbstractString)::Bool
    isfile(path) || return false
    return _file_head(path, 4) == UInt8[0x50, 0x4b, 0x03, 0x04]
end

function _check_existing_file(path::String)::Nothing
    is_zip_file(path) && throw(OldAssnFormatError(path))
    filesize(path) == 0 && return nothing # an empty file is a valid (new) SQLite database
    _file_head(path, length(_SQLITE_MAGIC)) == _SQLITE_MAGIC ||
        throw(ArgumentError("$(basename(path)) is not a Biscuit assignment file."))
    return nothing
end

# Run a statement that returns no rows we care about.
function _exec(db::SQLite.DB, sql::AbstractString, params=())
    q = DBI.execute(db, sql, params)
    DBI.close!(q)
    return nothing
end

# Run a query and return its first column, fully read, so no statement stays open (an open
# statement would hold a read lock and block COMMIT).
function _column(db::SQLite.DB, sql::AbstractString, params=())::Vector{Any}
    q = DBI.execute(db, sql, params)
    try
        return Any[row[1] for row in q]
    finally
        DBI.close!(q)
    end
end

function _configure!(db::SQLite.DB)::Nothing
    _exec(db, "PRAGMA busy_timeout=5000")
    _exec(db, "PRAGMA journal_mode=DELETE")
    _exec(db, "PRAGMA synchronous=FULL")
    return nothing
end

function _has_schema(db::SQLite.DB)::Bool
    return length(_column(db, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('files','meta')")) == 2
end

function _create_schema!(db::SQLite.DB)::Nothing
    _exec(db, "CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, data BLOB NOT NULL, modified TEXT NOT NULL)")
    _exec(db, "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    _exec(db, "INSERT OR IGNORE INTO meta (key, value) VALUES ('format_version', ?)", (FORMAT_VERSION,))
    return nothing
end

const _SYNC_HINT = "If the file is in a OneDrive, Dropbox, Google Drive or iCloud folder, the sync " *
    "program may be holding it. Let syncing finish, then try again."

function _open_db(path::String)::SQLite.DB
    attempts = 3
    for attempt in 1:attempts
        try
            db = SQLite.DB(path)
            try
                _configure!(db)
            catch
                close(db)
                rethrow()
            end
            return db
        catch e
            e isa OldAssnFormatError && rethrow()
            retryable = e isa SQLite.SQLiteException || e isa Base.IOError || e isa SystemError
            if !retryable
                rethrow()
            elseif attempt == attempts
                error("Could not open $(basename(path)): $(sprint(showerror, e))\n$_SYNC_HINT")
            end
            sleep(0.5 * attempt)
        end
    end
    error("unreachable")
end

"""
    open_store(path; create=false) -> Store

Open an assignment file. With `create=true` a missing file is created (and an existing one gets
any missing tables); otherwise the file must already exist. A zip `.assn` from an older Biscuit
throws `OldAssnFormatError`.
"""
function open_store(path::AbstractString; create::Bool=false)::Store
    path = abspath(String(path))
    if isfile(path)
        _check_existing_file(path)
    elseif !create
        throw(ArgumentError("Could not find $(path)"))
    end
    db = _open_db(path)
    try
        if create
            _create_schema!(db)
        elseif !_has_schema(db)
            throw(ArgumentError("$(basename(path)) is not a Biscuit assignment file."))
        end
    catch
        close(db)
        rethrow()
    end
    return Store(path, db, ReentrantLock(), 0)
end

function Base.close(store::Store)::Nothing
    lock(store.lock) do
        if store.db !== nothing
            close(store.db)
            store.db = nothing
        end
    end
    return nothing
end

"Open `path`, run `f(store)`, and close the store again (even on error)."
function with_store(f::Function, path::AbstractString; create::Bool=false)
    store = open_store(path; create)
    try
        return f(store)
    finally
        close(store)
    end
end

function _db(store::Store)::SQLite.DB
    db = store.db
    db === nothing && error("The assignment file $(basename(store.path)) is closed.")
    return db
end

"""
    transaction(f, store)

Run `f()` so that everything it writes lands together or not at all. Nested calls join the
outer transaction.
"""
function transaction(f::Function, store::Store)
    lock(store.lock) do
        db = _db(store)
        if store.depth > 0
            store.depth += 1
            try
                return f()
            finally
                store.depth -= 1
            end
        end
        _exec(db, "BEGIN IMMEDIATE")
        store.depth = 1
        local result
        try
            result = f()
        catch
            store.depth = 0
            try
                _exec(db, "ROLLBACK")
            catch
            end
            rethrow()
        end
        store.depth = 0
        _exec(db, "COMMIT")
        return result
    end
end

"""
    create_store_atomically(f, path) -> path

Build a new store at `<path>.partial`, run `f(store)` inside one transaction, then rename it over
`path`. A failed run leaves any existing `path` untouched and removes the partial file.
"""
function create_store_atomically(f::Function, path::AbstractString)::String
    path = abspath(String(path))
    partial = path * ".partial"
    _remove_db_file(partial)
    try
        with_store(partial; create=true) do store
            transaction(() -> f(store), store)
        end
        mv(partial, path; force=true)
    catch
        _remove_db_file(partial)
        rethrow()
    end
    return path
end

function _remove_db_file(path::AbstractString)::Nothing
    rm(path; force=true)
    rm(path * "-journal"; force=true)
    return nothing
end

### Paths ###

function _norm(relpath::AbstractString)::String
    p = replace(String(relpath), '\\' => '/')
    while startswith(p, "./")
        p = p[3:end]
    end
    (isempty(p) || startswith(p, "/") || occursin(r"^[A-Za-z]:", p) ||
     any(==(".."), split(p, '/'))) && throw(ArgumentError("Unsafe path in assignment file: $(repr(relpath))"))
    return p
end

function _norm_prefix(prefix::AbstractString)::String
    isempty(prefix) && return ""
    p = replace(String(prefix), '\\' => '/')
    while startswith(p, "./")
        p = p[3:end]
    end
    return p
end

_now_str() = Dates.format(Dates.now(), dateformat"yyyy-mm-ddTHH:MM:SS")

### Files ###

"The bytes stored at `relpath`, or `nothing`."
function read_file(store::Store, relpath::AbstractString)::Union{Vector{UInt8}, Nothing}
    key = _norm(relpath)
    lock(store.lock) do
        rows = _column(_db(store), "SELECT data FROM files WHERE path = ?", (key,))
        isempty(rows) && return nothing
        data = rows[1]
        return data isa Vector{UInt8} ? data : Vector{UInt8}(codeunits(string(data)))
    end
end

"The parsed JSON stored at `relpath` (mutable Dicts/Vectors, see JsonIO), or `nothing`."
function read_json(store::Store, relpath::AbstractString)
    bytes = read_file(store, relpath)
    bytes === nothing && return nothing
    return json_parse(bytes)
end

function write_file!(store::Store, relpath::AbstractString, bytes::AbstractVector{UInt8})::Nothing
    key = _norm(relpath)
    data = bytes isa Vector{UInt8} ? bytes : Vector{UInt8}(bytes)
    transaction(store) do
        _exec(_db(store), "INSERT OR REPLACE INTO files (path, data, modified) VALUES (?, ?, ?)",
            (key, data, _now_str()))
    end
    return nothing
end
write_file!(store::Store, relpath::AbstractString, text::AbstractString) =
    write_file!(store, relpath, Vector{UInt8}(codeunits(String(text))))

write_json!(store::Store, relpath::AbstractString, obj) = write_file!(store, relpath, json_string(obj))

function has_file(store::Store, relpath::AbstractString)::Bool
    key = _norm(relpath)
    lock(store.lock) do
        return !isempty(_column(_db(store), "SELECT 1 FROM files WHERE path = ?", (key,)))
    end
end

"Sorted relative paths of every stored file whose path starts with `prefix`."
function list_files(store::Store; prefix::AbstractString="")::Vector{String}
    p = _norm_prefix(prefix)
    lock(store.lock) do
        rows = isempty(p) ?
            _column(_db(store), "SELECT path FROM files ORDER BY path") :
            _column(_db(store), "SELECT path FROM files WHERE substr(path, 1, length(?)) = ? ORDER BY path", (p, p))
        return String[String(r) for r in rows]
    end
end

function delete_file!(store::Store, relpath::AbstractString)::Nothing
    key = _norm(relpath)
    transaction(store) do
        _exec(_db(store), "DELETE FROM files WHERE path = ?", (key,))
    end
    return nothing
end

"Delete every file whose path starts with `prefix` (`prefix=\"\"` deletes all files)."
function delete_files!(store::Store; prefix::AbstractString)::Nothing
    p = _norm_prefix(prefix)
    transaction(store) do
        if isempty(p)
            _exec(_db(store), "DELETE FROM files")
        else
            _exec(_db(store), "DELETE FROM files WHERE substr(path, 1, length(?)) = ?", (p, p))
        end
    end
    return nothing
end

const _IMPORT_SKIP = (".DS_Store", "Thumbs.db", "desktop.ini")

"""
    import_dir!(store, dir; prefix="")

Copy every file under `dir` into the store (under `prefix`), in one transaction. Existing files
at the same paths are replaced; nothing else is removed.
"""
function import_dir!(store::Store, dir::AbstractString; prefix::AbstractString="")::Int
    root = abspath(String(dir))
    isdir(root) || throw(ArgumentError("Not a folder: $root"))
    p = _norm_prefix(prefix)
    !isempty(p) && !endswith(p, "/") && (p *= "/")
    n = 0
    transaction(store) do
        for (dir_path, _, file_names) in walkdir(root)
            for name in sort(file_names)
                name in _IMPORT_SKIP && continue
                full = joinpath(dir_path, name)
                rel = replace(relpath(full, root), '\\' => '/')
                write_file!(store, p * rel, read(full))
                n += 1
            end
        end
    end
    return n
end

"""
    export_files(store, dir; prefix="") -> dir

Write every stored file whose path starts with `prefix` into `dir`, keeping its relative path.
"""
function export_files(store::Store, dir::AbstractString; prefix::AbstractString="")::String
    root = abspath(String(dir))
    mkpath(root)
    for rel in list_files(store; prefix)
        key = _norm(rel)
        target = joinpath(root, split(key, '/')...)
        mkpath(dirname(target))
        write(target, something(read_file(store, key), UInt8[]))
    end
    return root
end

### Meta ###

function get_meta(store::Store, key::AbstractString)::Union{String, Nothing}
    lock(store.lock) do
        rows = _column(_db(store), "SELECT value FROM meta WHERE key = ?", (String(key),))
        return isempty(rows) ? nothing : String(rows[1])
    end
end

function set_meta!(store::Store, key::AbstractString, value::AbstractString)::Nothing
    transaction(store) do
        _exec(_db(store), "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (String(key), String(value)))
    end
    return nothing
end

function delete_meta!(store::Store, key::AbstractString)::Nothing
    transaction(store) do
        _exec(_db(store), "DELETE FROM meta WHERE key = ?", (String(key),))
    end
    return nothing
end

### Open on another computer ###

const OPEN_BY_KEY = "open_by"
const OPEN_BY_FRESH_SECONDS = 180

_this_host() = try
    String(gethostname())
catch
    "unknown"
end

function _open_by(store::Store)::Union{Dict{String, Any}, Nothing}
    raw = get_meta(store, OPEN_BY_KEY)
    raw === nothing && return nothing
    parsed = try
        json_parse(raw)
    catch
        return nothing
    end
    return parsed isa AbstractDict ? parsed : nothing
end

"""
    open_elsewhere_host(store) -> Union{String, Nothing}

The host name of another computer that has this file open for grading, judged by an `open_by`
heartbeat less than 3 minutes old; `nothing` otherwise.
"""
function open_elsewhere_host(store::Store)::Union{String, Nothing}
    info = _open_by(store)
    info === nothing && return nothing
    host = string(get(info, "host", ""))
    beat = get(info, "heartbeat", nothing)
    (isempty(host) || host == _this_host() || !(beat isa Real)) && return nothing
    return time() - beat < OPEN_BY_FRESH_SECONDS ? host : nothing
end

"Record (or refresh) that this process has the file open."
function claim_open_by!(store::Store)::Nothing
    set_meta!(store, OPEN_BY_KEY, json_string(Dict(
        "host" => _this_host(),
        "pid" => getpid(),
        "heartbeat" => time(),
    )))
    return nothing
end

"Clear `open_by` if this process set it."
function release_open_by!(store::Store)::Nothing
    info = _open_by(store)
    info === nothing && return nothing
    if string(get(info, "host", "")) == _this_host() && get(info, "pid", nothing) == getpid()
        delete_meta!(store, OPEN_BY_KEY)
    end
    return nothing
end

### Synced folders ###

const _SYNC_SEGMENTS = ("onedrive", "dropbox", "google drive", "icloud drive", "mobile documents")

"""
True when `path` is inside a folder that a sync program (OneDrive, Dropbox, Google Drive, iCloud)
probably manages.
"""
function is_in_sync_folder(path::AbstractString)::Bool
    full = abspath(String(path))
    for var in ("OneDrive", "OneDriveCommercial", "OneDriveConsumer")
        root = get(ENV, var, "")
        isempty(root) && continue
        startswith(lowercase(full), lowercase(abspath(root))) && return true
    end
    for seg in splitpath(full)
        s = lowercase(seg)
        any(name -> s == name || startswith(s, name * " ") || startswith(s, name * "-"), _SYNC_SEGMENTS) && return true
        # "GoogleDrive-<account>" (Google Drive for desktop on macOS), "OneDrive - Company"
        (startswith(s, "googledrive") || startswith(s, "onedrive")) && return true
    end
    return false
end

"The note to show when `path` is in a synced folder, or `nothing`."
function sync_folder_note(path::AbstractString)::Union{String, Nothing}
    is_in_sync_folder(path) || return nothing
    return "Note: $(basename(String(path))) is in a synced folder. Let syncing finish before opening it on another computer."
end

### Scan batches ###

"""
`batches.json` records each run of Process Scans that added scans to the file:

    {"non_biscuit": false,
     "batches": [{"batch": 1, "scan_source": "...", "processed_at": "...", "assn_ids": [0, 3]}]}

A file fresh from Create Assignment has `"batches": []`. "Has scans" means at least one batch.
"""
const BATCHES_FILE = "batches.json"

new_batches(; non_biscuit::Bool=false) = Dict{String, Any}("non_biscuit" => non_biscuit, "batches" => Any[])

const NO_BATCHES_MESSAGE = "This .assn has no batches.json, so it was made by an older version of Biscuit " *
    "and can't be used. Create the assignment again."

"""
    read_batches(store) -> Dict

The file's `batches.json`. Throws a friendly error when it is missing (a file from an older
Biscuit).
"""
function read_batches(store::Store)::Dict{String, Any}
    data = read_json(store, BATCHES_FILE)
    data isa AbstractDict || throw(ArgumentError(NO_BATCHES_MESSAGE))
    out = Dict{String, Any}(String(k) => v for (k, v) in data)
    get(out, "batches", nothing) isa AbstractVector || (out["batches"] = Any[])
    out["non_biscuit"] = get(out, "non_biscuit", false) === true
    return out
end

batch_entries(batches::AbstractDict)::Vector{Any} =
    Any[b for b in get(batches, "batches", Any[]) if b isa AbstractDict]

batch_count(batches::AbstractDict)::Int = length(batch_entries(batches))

"The last batch entry, or `nothing` when the file has no scans yet."
function latest_batch(batches::AbstractDict)
    entries = batch_entries(batches)
    return isempty(entries) ? nothing : entries[end]
end

"""
    assn_file_summary(path) -> Dict

What Create Assignment and Process Scans show about a `.assn` path: `exists`, and for a readable
file `batch_count`, `assn_count` (assns scanned so far) and `non_biscuit`. When the file exists
but can't be used, `error` holds the reason (old format, no `batches.json`, not an assignment).
"""
function assn_file_summary(path::AbstractString)::Dict{String, Any}
    out = Dict{String, Any}("exists" => isfile(path))
    out["exists"] || return out
    try
        with_store(path) do store
            batches = read_batches(store)
            processed = read_json(store, "processed_assn_data.json")
            out["batch_count"] = batch_count(batches)
            out["non_biscuit"] = batches["non_biscuit"]
            out["assn_count"] = processed isa AbstractDict ? length(processed) : 0
        end
    catch e
        out["error"] = e isa OldAssnFormatError ? OLD_FORMAT_MESSAGE :
            e isa ArgumentError ? e.msg : sprint(showerror, e)
    end
    return out
end

### Creating an assignment file ###

"""
    create_archive(; archive_path, master_file, json_dir, class_csv_file=nothing)

Write a new assignment file holding `master.json`, the other `JSON_FILES` found in `json_dir`, and
the class roster CSV (if any). Built at `<archive_path>.partial` and renamed into place.
"""
function create_archive(;
    archive_path::String,
    master_file::String,
    json_dir::String,
    class_csv_file::Union{Nothing, AbstractString}=nothing,
)::String
    @assert isfile(master_file) "Missing master file: $master_file"
    if class_csv_file !== nothing
        isfile(class_csv_file) || throw(ArgumentError("Class CSV not found: $class_csv_file"))
    end
    return create_store_atomically(archive_path) do store
        write_file!(store, "master.json", read(master_file))
        for file_name in JSON_FILES
            file_name == "master.json" && continue
            source_file = joinpath(json_dir, file_name)
            isfile(source_file) && write_file!(store, file_name, read(source_file))
        end
        if class_csv_file !== nothing
            write_file!(store, basename(String(class_csv_file)), read(String(class_csv_file)))
        end
    end
end

end # module
