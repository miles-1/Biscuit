# Utility helpers included into Server (same scope as routes: HTTP, JSON, CSV, STATE).

function _print_friendly_error(err; bt=nothing)::Nothing
    println("Error:")
    msg = isnothing(bt) ? sprint(showerror, err) : sprint(showerror, err, bt)
    for line in split(msg, '\n')
        println("  " * line)
    end
    return nothing
end

function _optional_path(value)::Union{Nothing,String}
    isa(value, AbstractString) || return nothing
    stripped = strip(String(value))
    return isempty(stripped) ? nothing : stripped
end

function _required_positive_int(value, label::AbstractString)::Int
    isa(value, Real) && isfinite(value) && isinteger(value) && value >= 1 ||
        throw(ArgumentError("`$label` must be a whole number of at least 1, got $(repr(value))"))
    return Int(value)
end

function _required_nonnegative_number(value, label::AbstractString)::Float64
    isa(value, Real) && isfinite(value) && value >= 0 ||
        throw(ArgumentError("`$label` must be a number of at least 0, got $(repr(value))"))
    return Float64(value)
end

"""
User-facing message for Google Drive API failures. Network blips become a short retry hint
instead of a raw HTTP.Exceptions.ConnectError stack dump.
"""
function _friendly_drive_error(err)::String
    msg = sprint(showerror, err)
    lower = lowercase(msg)
    if occursin("ehostunreach", lower) ||
       occursin("enetunreach", lower) ||
       occursin("econnrefused", lower) ||
       occursin("econnreset", lower) ||
       occursin("etimedout", lower) ||
       occursin("timed out", lower) ||
       occursin("host is unreachable", lower) ||
       occursin("nodename nor servname", lower) ||
       occursin("name or service not known", lower) ||
       occursin("connecterror", lower) ||
       occursin("could not resolve host", lower) ||
       occursin("network is unreachable", lower) ||
       occursin("temporary failure in name resolution", lower)
        return "Internet connection looks unstable or Google Drive is unreachable. Check your connection and try again."
    end
    return msg
end

# Compile per-student feedback PDFs via Typst's experimental bundle export into `output_dir`.
function compile_feedback_bundle(;
    grading_data_file::String,
    annotated_scan_folder::String,
    output_dir::String,
)::Nothing
    @assert isfile(grading_data_file) "grading data file not found: $grading_data_file"
    @assert isdir(annotated_scan_folder) "annotated scan folder not found: $annotated_scan_folder"
    if isdir(output_dir)
        rm(output_dir; recursive=true)
        println("The folder $output_dir already existed, so it was deleted.")
    end
    scanned_pages_file = ProcessScans.write_assn_scanned_pages(annotated_scan_folder)
    # Typst stdin compile resolves json()/image() paths relative to its working directory (the
    # project root), so run it in the folder holding the exported files and pass relative paths.
    work_dir = dirname(abspath(grading_data_file))
    rel(path) = replace(relpath(abspath(path), work_dir), "\\" => "/")
    typst_compile_feedback_bundle(;
        grading_data_file=rel(grading_data_file),
        annotated_scan_folder=rel(annotated_scan_folder),
        assn_scanned_pages_file=rel(scanned_pages_file),
        output_dir=abspath(output_dir),
        work_dir,
    )
    return nothing
end


"The store of the .assn open for grading / Verify Scans, or `nothing`."
function _session_store()::Union{Store, Nothing}
    store = get(STATE, "assn_store", nothing)
    return (store isa Store && isopen(store)) ? store : nothing
end

function _require_session_store()::Store
    store = _session_store()
    store === nothing && error("No assignment file is open.")
    return store
end

function _stop_open_by_timer!()::Nothing
    timer = get(STATE, "open_by_timer", nothing)
    timer isa Timer && close(timer)
    STATE["open_by_timer"] = nothing
    return nothing
end

"""
Close the open .assn session (if any): stop the heartbeat, clear this process's `open_by` mark,
and close the store. Grading work is already saved by then.
"""
function _close_assn_session!()::Nothing
    _stop_open_by_timer!()
    store = get(STATE, "assn_store", nothing)
    if store isa Store && isopen(store)
        try
            release_open_by!(store)
        catch e
            @warn "Could not clear open_by mark" exception=e
        end
        close(store)
    end
    STATE["assn_store"] = nothing
    STATE["assn_archive_path"] = nothing
    STATE["assn_session_purpose"] = nothing
    return nothing
end

const OPEN_BY_HEARTBEAT_SECONDS = 60

"""
Make `store` the open session: mark it as open by this computer and refresh that mark every
minute, so another computer opening the same synced file can warn first.
"""
function _start_assn_session!(store::Store, path::AbstractString; purpose::AbstractString="grading")::Nothing
    _close_assn_session!()
    STATE["assn_store"] = store
    STATE["assn_archive_path"] = String(path)
    STATE["assn_session_purpose"] = String(purpose)
    try
        claim_open_by!(store)
    catch e
        @warn "Could not record open_by mark" exception=e
    end
    STATE["open_by_timer"] = Timer(OPEN_BY_HEARTBEAT_SECONDS; interval=OPEN_BY_HEARTBEAT_SECONDS) do _
        try
            isopen(store) && claim_open_by!(store)
        catch e
            @warn "Could not refresh open_by heartbeat" exception=e
        end
    end
    return nothing
end

function _same_path(a, b)::Bool
    (isa(a, AbstractString) && isa(b, AbstractString)) || return false
    return abspath(String(a)) == abspath(String(b))
end

# The scan_results.json entries of the file's latest batch (Verify Scans only ever shows that one).
function _latest_batch_results(store::Store, results)::Vector{Any}
    results isa AbstractVector || return Any[]
    latest = latest_batch(read_batches(store))
    latest === nothing && return Any[]
    n = get(latest, "batch", nothing)
    return Any[r for r in results if r isa AbstractDict && get(r, "batch", nothing) == n]
end

"True when `path` is the .assn open in this server's grading / Verify Scans session."
_is_session_file(path)::Bool = _session_store() !== nothing && _same_path(STATE["assn_archive_path"], path)

"""
Make sure Process Scans may write a batch into `assn_file`: a grading session on it must be
closed first (its view of the file would go stale), while Verify Scans' own session is closed here,
since Finalize is what Verify runs Process Scans for. Another computer's fresh `open_by` heartbeat
is checked by `process_scans` itself.
"""
function _release_file_for_processing!(assn_file::AbstractString)::Nothing
    _is_session_file(assn_file) || return nothing
    if STATE["assn_session_purpose"] == "verify"
        _close_assn_session!()
        return nothing
    end
    throw(ArgumentError(
        "$(basename(String(assn_file))) is open in Grade Assignments. Leave grading (Back or Home) " *
        "before adding scans to it."
    ))
end

"Status of a `.assn` for the Create Assignment / Process Scans screens (see `assn_file_summary`)."
function assn_status(path::AbstractString)::Dict{String, Any}
    out = assn_file_summary(path)
    out["open_in_grading"] = _is_session_file(path) && STATE["assn_session_purpose"] != "verify"
    out["processing"] = _same_path(STATE["processing_assn_path"], path)
    if out["exists"] && !haskey(out, "error")
        host = try
            with_store(open_elsewhere_host, path)
        catch
            nothing
        end
        out["open_elsewhere_host"] = host
    end
    return out
end

const _PNG_HEADERS = [
    "Content-Type" => "image/png",
    "Cache-Control" => "no-store, no-cache, must-revalidate",
    "Pragma" => "no-cache",
]

# Page numbers stored under `annotated/assn_<id>/` (files named like 0002.png).
function _store_scanned_pages(store, assn_id::AbstractString)::Vector{Int64}
    prefix = "annotated/assn_$assn_id/"
    pages = Int64[]
    for path in list_files(store; prefix)
        m = match(r"^(\d+)\.png$"i, path[(length(prefix) + 1):end])
        m === nothing || push!(pages, parse(Int64, m.captures[1]))
    end
    return sort!(pages)
end

function _read_from_store(store::Store, file_name::String; give_default::Bool=false)::Union{Dict,NamedTuple,AbstractVector}
    bytes = read_file(store, file_name)
    if bytes === nothing
        give_default && return Dict()
        error("Expected file $file_name in the assignment file, none found")
    end
    if endswith(lowercase(file_name), ".json")
        return json_parse(bytes)
    elseif endswith(lowercase(file_name), ".csv")
        return CSV.read(IOBuffer(bytes), NamedTuple)
    else
        error("Expected file $file_name in the assignment file, but it is not a .json or .csv file")
    end
end

_read_from_store(file_name::String; give_default::Bool=false) =
    _read_from_store(_require_session_store(), file_name; give_default)

"""
The store's single top-level class roster CSV path (e.g. `Period 3.csv`), or `nothing` if there is
none. Errors if there is more than one.
"""
function store_roster_entry(store::Store)::Union{String, Nothing}
    csvs = filter(list_files(store)) do name
        endswith(lowercase(name), ".csv") && !occursin('/', name) && !startswith(name, ".")
    end
    isempty(csvs) && return nothing
    length(csvs) > 1 && error(
        "$(basename(store.path)) contains multiple CSV files ($(join(csvs, ", "))); expected at most one class roster CSV."
    )
    return csvs[1]
end

"""
Run `f(csv_path)` on the store's roster written out to a scratch file (keeping its name, which is
the class name), or return `nothing` when the store has no roster.
"""
function _with_store_roster(f::Function, store::Store)
    entry = store_roster_entry(store)
    entry === nothing && return nothing
    return mktempdir() do dir
        path = joinpath(dir, entry)
        write(path, read_file(store, entry))
        f(path)
    end
end

function roster_class_name_from_path(csv_path::AbstractString)::String
    return first(splitext(basename(csv_path)))
end

function _required_class_name(value)::String
    name = _optional_path(value)
    name === nothing && throw(ArgumentError("`class_name` is required."))
    isfile(class_csv_path(name)) || throw(ArgumentError("No class named $(repr(name)) is registered."))
    return name
end

# Fresh training runs get the full schedule; a fine-tune starts from weights that already
# work, so it only needs enough epochs to absorb the new samples.
const TRAIN_EPOCHS = 40
const FINE_TUNE_EPOCHS = 15

"""
Compare rosters by their parsed rows rather than their bytes, so a re-export with
different column order, quoting, or line endings does not read as a change.
"""
function _roster_signature(csv_path::AbstractString)::Union{Nothing, Vector{NTuple{4, String}}}
    table = try
        read_roster_table(csv_path)
    catch
        return nothing
    end
    cell(column, index) = begin
        haskey(table, column) || return ""
        value = getproperty(table, column)[index]
        (ismissing(value) || value === nothing) ? "" : strip(string(value))
    end
    return [
        (cell(:Student, i), cell(:ID, i), cell(:Section, i), cell(:Email, i))
        for i in eachindex(table.Student)
    ]
end

"""
    roster_sync_status(archive_csv_path)

Whether the roster inside an archive still matches the app's class of the same
name. `differs` is only meaningful when `app_roster_exists` and both files parse.
"""
function roster_sync_status(archive_csv_path::Union{Nothing, AbstractString})::Dict{String, Any}
    if archive_csv_path === nothing
        return Dict{String, Any}("class_name" => nothing, "app_roster_exists" => false, "differs" => false)
    end
    class_name = roster_class_name_from_path(archive_csv_path)
    app_csv = try
        class_csv_path(class_name)
    catch
        return Dict{String, Any}("class_name" => class_name, "app_roster_exists" => false, "differs" => false)
    end
    if !isfile(app_csv)
        return Dict{String, Any}("class_name" => class_name, "app_roster_exists" => false, "differs" => false)
    end
    archive_rows = _roster_signature(archive_csv_path)
    app_rows = _roster_signature(app_csv)
    differs = archive_rows === nothing || app_rows === nothing ?
        read(archive_csv_path, String) != read(app_csv, String) :
        archive_rows != app_rows
    return Dict{String, Any}(
        "class_name" => class_name,
        "app_roster_exists" => true,
        "app_roster_path" => app_csv,
        "archive_roster_path" => String(archive_csv_path),
        "differs" => differs,
        "app_num_students" => app_rows === nothing ? nothing : length(app_rows),
        "archive_num_students" => archive_rows === nothing ? nothing : length(archive_rows),
    )
end

"""
    archive_roster_status(archive_path)

`roster_sync_status` for an `.assn` file.
"""
function archive_roster_status(archive_path::AbstractString)::Dict{String, Any}
    none = Dict{String, Any}("class_name" => nothing, "app_roster_exists" => false, "differs" => false)
    status = try
        with_store(archive_path) do store
            store_roster_status(store)
        end
    catch e
        e isa OldAssnFormatError && rethrow()
        return none
    end
    return status === nothing ? none : status
end

"`roster_sync_status` for the roster inside `store`, or `nothing` when it has none."
function store_roster_status(store::Store)::Union{Dict{String, Any}, Nothing}
    status = _with_store_roster(roster_sync_status, store)
    status === nothing && return nothing
    status["archive_roster_path"] = store.path
    return status
end

"""
Copy the app's class roster over the one in an assignment file, keeping the file's roster name
so it never ends up with two rosters.
"""
function apply_app_roster_to_store!(store::Store)::Dict{String, Any}
    entry = store_roster_entry(store)
    entry === nothing && throw(ArgumentError("This assignment file has no class roster CSV to update."))
    status = store_roster_status(store)
    status["app_roster_exists"] || throw(ArgumentError(
        "No class named $(repr(status["class_name"])) is registered in the app."
    ))
    write_file!(store, entry, read(status["app_roster_path"]))
    return status
end

function _read_session_roster(; give_default::Bool=false)
    store = _require_session_store()
    roster = _with_store_roster(store) do path
        (path=store.path, class_name=roster_class_name_from_path(path), table=read_roster_table(path))
    end
    if roster === nothing
        give_default && return nothing
        error("Expected a class roster CSV in the assignment file, none found")
    end
    return roster
end

# `page => number of questions` for one assignment version in page_elements.json.
function _layout_page_question_counts(page_elements, assn_id)::Dict{Int64, Int64}
    pe = isa(page_elements, AbstractDict) ? get(page_elements, string(assn_id), nothing) : nothing
    isa(pe, AbstractDict) || return Dict{Int64, Int64}()
    counts = Dict{Int64, Int64}()
    for (page, elems) in pe
        p = tryparse(Int64, string(page))
        p === nothing && continue
        counts[p] = isa(elems, AbstractDict) ? length(get(elems, "q_heights", [])) : 0
    end
    return counts
end

# Pages of each scanned assignment that no scan page was identified as, from scan_results.json.
# Assignments with no identified page at all were not handed in, so they are not listed.
function _missing_layout_pages(scan_results, page_elements)::Vector{NamedTuple}
    present = Dict{Int64, Set{Int64}}()
    for r in scan_results
        isa(r, AbstractDict) && get(r, "identified", false) === true || continue
        haskey(r, "assn_id") && haskey(r, "page") || continue
        push!(get!(() -> Set{Int64}(), present, Int64(r["assn_id"])), Int64(r["page"]))
    end
    out = NamedTuple[]
    for assn_id in sort!(collect(keys(present)))
        layout = _layout_page_question_counts(page_elements, assn_id)
        for page in sort!(collect(keys(layout)))
            page in present[assn_id] && continue
            push!(out, (; assn_id, page, n_questions=layout[page]))
        end
    end
    return out
end

function _selection_question_paths(questions::AbstractVector, prefix::Vector{Int64}=Int64[])::Vector{Vector{Int64}}
    paths = Vector{Vector{Int64}}()
    for node in questions
        path = [prefix; Int64(isa(node, Integer) ? node : node["indx"])]
        if isa(node, AbstractDict) && haskey(node, "questions")
            append!(paths, _selection_question_paths(node["questions"], path))
        else
            push!(paths, path)
        end
    end
    return paths
end

_has_typed_answer(ca) = isa(ca, AbstractString) ? !isempty(strip(ca)) : (isa(ca, AbstractVector) && !isempty(ca))

# Essay and fill-in-the-blank answers are Typst markup that can use each version's random values,
# so every scanned version gets its own render. Identical SVGs are stored once, in `svgs`, and
# `answers[assn_id][question_id]` is an index into it.
function _build_answer_svgs_from_store(store::Store)::Dict{String, Any}
    master = _read_from_store(store, "master.json")
    selection = _read_from_store(store, "selection.json")
    processed = _read_from_store(store, "processed_assn_data.json")
    answered_ids = Set{String}(
        q["id"] for q in _flatten_master_questions_export(master["questions"])
        if get(q, "type", "") in ("essay", "fill_blank") && _has_typed_answer(get(q, "correct_answer", nothing))
    )
    jobs = Dict{String, Any}[]
    for ver in selection["versions"]
        Bool(get(ver, "is_key", false)) && continue
        haskey(processed, string(ver["assn_id"])) || continue
        ids = [join(p, "-") for p in _selection_question_paths(ver["questions"]) if "q" * join(p, ".") in answered_ids]
        isempty(ids) || push!(jobs, Dict{String, Any}("assn_id" => ver["assn_id"], "ids" => ids))
    end
    result = Dict{String, Any}(
        "assn_ids" => collect(keys(processed)),
        "svgs" => String[],
        "answers" => Dict{String, Any}(),
    )
    isempty(jobs) && return result
    # Typst only reads files under its root, so render in a scratch folder holding the inputs.
    temp_dir = mktempdir()
    render_dir = mkpath(joinpath(temp_dir, ".answers"))
    write(joinpath(temp_dir, "master.json"), read_file(store, "master.json"))
    write(joinpath(temp_dir, "selection.json"), read_file(store, "selection.json"))
    try
        jobs_file = joinpath(render_dir, "jobs.json")
        open(jobs_file, "w") do f
            json_print(f, jobs)
        end
        typst_compile_answer_svgs(;
            work_dir=temp_dir,
            master_file=joinpath(temp_dir, "master.json"),
            selection_file=joinpath(temp_dir, "selection.json"),
            jobs_file,
            output_pattern=joinpath(render_dir, "answer-{p}.svg"),
        )
        svg_indices = Dict{String, Int}()
        page = 0
        for job in jobs
            by_question = result["answers"][string(job["assn_id"])] = Dict{String, Any}()
            for id in job["ids"]
                page += 1
                svg = read(joinpath(render_dir, "answer-$page.svg"), String)
                by_question["q" * replace(id, "-" => ".")] = get!(svg_indices, svg) do
                    push!(result["svgs"], svg)
                    length(result["svgs"]) - 1
                end
            end
        end
    finally
        rm(temp_dir; recursive=true, force=true)
    end
    return result
end

function _flatten_master_questions_export(questions::AbstractVector, path::String="")::Vector{Dict{String, Any}}
    results = Vector{Dict{String, Any}}()
    for (i, q) in enumerate(questions)
        indx0 = i - 1
        q_path = isempty(path) ? string(indx0) : string(path, ".", indx0)
        if isa(q, Dict) && haskey(q, "questions")
            append!(results, _flatten_master_questions_export(q["questions"], q_path))
        elseif isa(q, Dict)
            q = copy(q)
            q["id"] = "q" * q_path
            push!(results, q)
        end
    end
    return results
end

function _format_tf_pattern(nopts::Int, true_indices)::String
    true_set = Set{Int64}(Int64.(true_indices))
    return join([i in true_set ? "T" : "F" for i in 0:(nopts - 1)], ",")
end

function _format_master_answer_cell(q_type::String, master_answer)::String
    if q_type == "multiple_choice"
        return isa(master_answer, Integer) ? string(master_answer) : "NA"
    elseif q_type == "true_false"
        if !isa(master_answer, AbstractVector)
            return "NA"
        end
        parts = String[]
        for v in master_answer
            if v === true || v == true
                push!(parts, "T")
            elseif v === false || v == false
                push!(parts, "F")
            else
                push!(parts, "NA")
            end
        end
        return join(parts, ",")
    end
    return "NA"
end

function _answer_column_header(master_q::Dict)::String
    qid = string(master_q["id"])
    q_type = string(get(master_q, "type", ""))
    ca = get(master_q, "correct_answer", nothing)
    if isnothing(ca)
        return "$qid - answer"
    end
    if q_type == "multiple_choice" && isa(ca, Integer)
        return "$qid - answer:$ca"
    elseif q_type == "true_false"
        nopts = if haskey(master_q, "options")
            length(master_q["options"])
        elseif haskey(master_q, "func_options")
            length(master_q["func_options"])
        elseif isa(ca, AbstractVector) && !isempty(ca)
            maximum(Int64.(ca)) + 1
        else
            0
        end
        nopts > 0 || return "$qid - answer"
        return "$qid - answer:" * _format_tf_pattern(nopts, ca)
    end
    return "$qid - answer"
end

function _entry_total_points(entry::Dict)::Union{Float64, Missing}
    if haskey(entry, "total_points") && isa(entry["total_points"], Number)
        return Float64(entry["total_points"])
    end
    total = 0.0
    has_any = false
    for q in get(entry, "questions", Any[])
        isa(q, Dict) || continue
        pts = get(q, "points", nothing)
        if isa(pts, Number)
            total += Float64(pts)
            has_any = true
        end
    end
    return has_any ? total : missing
end

function _assignment_max_points(master::Dict)::Union{Float64, Missing}
    total = 0.0
    has_any = false
    for mq in _flatten_master_questions_export(get(master, "questions", Any[]))
        pts = get(mq, "points", nothing)
        if isa(pts, Number)
            total += Float64(pts)
            has_any = true
        end
    end
    return has_any ? total : missing
end

function _csv_field(value)::String
    (value === missing || value === nothing) && return ""
    s = string(value)
    if occursin(r"[\",\n\r]", s) || startswith(s, " ") || endswith(s, " ")
        return "\"" * replace(s, "\"" => "\"\"") * "\""
    end
    return s
end

function _csv_number_field(value)::String
    (value === missing || value === nothing) && return ""
    # Sums of 2-decimal scores pick up float noise (0.67 + 0.33 + 1.1 = 2.1000000000000005).
    isa(value, AbstractFloat) && isfinite(value) && (value = round(value; digits=6))
    if isa(value, Integer)
        return string(value)
    elseif isa(value, AbstractFloat) && isfinite(value) && isinteger(value)
        return string(Int64(value))
    end
    return string(value)
end

const ASSIGNMENT_SCORES_HEADER = "Assignment Scores"
const POINTS_POSSIBLE_CELL = "    Points Possible"

function _canvas_assignment_column_name(master::Dict)::String
    raw = strip(string(get(master, "title", ASSIGNMENT_SCORES_HEADER)))
    isempty(raw) && return ASSIGNMENT_SCORES_HEADER
    cleaned = replace(raw, r"[^A-Za-z0-9 (){}\[\]/\-]" => "")
    cleaned = strip(replace(cleaned, r" +" => " "))
    return isempty(cleaned) ? ASSIGNMENT_SCORES_HEADER : cleaned
end

# Canvas-style non-detailed scores CSV: Student, optional ID, optional Section, assignment title,
# plus a "    Points Possible" row under the header. Email is never included.
function _write_canvas_scores_csv(
    path::String,
    rows::Vector{Dict{String, Any}},
    has_id::Bool,
    has_section::Bool,
    score_header::String,
    max_points::Union{Float64, Missing},
)::Nothing
    headers = String["Student"]
    has_id && push!(headers, "ID")
    has_section && push!(headers, "Section")
    push!(headers, score_header)
    open(path, "w") do io
        println(io, join(headers, ","))
        max_cell = _csv_number_field(max_points)
        pp_cells = String[POINTS_POSSIBLE_CELL]
        has_id && push!(pp_cells, "")
        has_section && push!(pp_cells, "")
        push!(pp_cells, max_cell)
        println(io, join(pp_cells, ","))
        for row in rows
            cells = String[_csv_field(get(row, "Student", missing))]
            has_id && push!(cells, _csv_field(get(row, "ID", missing)))
            has_section && push!(cells, _csv_field(get(row, "Section", missing)))
            push!(cells, _csv_number_field(get(row, score_header, missing)))
            println(io, join(cells, ","))
        end
    end
    return nothing
end

function _write_csv_rows(path::String, headers::Vector{String}, rows::Vector{Dict{String, Any}})::Nothing
    col_syms = Tuple(Symbol(h) for h in headers)
    if isempty(rows)
        # Header-only file.
        open(path, "w") do io
            println(io, join(headers, ","))
        end
        return nothing
    end
    named_rows = [
        NamedTuple{col_syms}(Tuple(get(row, h, missing) for h in headers))
        for row in rows
    ]
    CSV.write(path, named_rows)
    return nothing
end

function detailed_scores_csv_path(archive_path::AbstractString)::String
    stem = first(splitext(basename(archive_path)))
    return joinpath(dirname(archive_path), "$(stem)_scores_detailed.csv")
end

function scores_csv_path(archive_path::AbstractString)::String
    stem = first(splitext(basename(archive_path)))
    return joinpath(dirname(archive_path), "$(stem)_scores.csv")
end

# Write `_scores_detailed.csv` and `_scores.csv` next to the loaded .assn archive.
# Returns (detailed_path, scores_path).
function export_score_csvs(;
    grading_data::Dict,
    master::Dict,
    students_table::Union{Nothing,NamedTuple},
    archive_path::String,
    class_name::Union{Nothing, AbstractString}=nothing,
)::Tuple{String, String}
    detailed_path = detailed_scores_csv_path(archive_path)
    scores_path = scores_csv_path(archive_path)

    master_qs = _flatten_master_questions_export(get(master, "questions", Any[]))

    # --- detailed CSV ---
    col_specs = Any[]
    question_headers = String[]
    for mq in master_qs
        qid = string(mq["id"])
        q_type = string(get(mq, "type", ""))
        has_points = haskey(mq, "points")
        if q_type == "multiple_choice" || q_type == "true_false"
            ah = _answer_column_header(mq)
            push!(question_headers, ah)
            push!(col_specs, (kind=:answer, qid=qid, header=ah, q_type=q_type))
            if has_points
                sh = "$qid - score"
                push!(question_headers, sh)
                push!(col_specs, (kind=:score, qid=qid, header=sh, q_type=q_type))
            end
        elseif q_type == "essay" || q_type == "fill_blank"
            if has_points
                sh = "$qid - score"
                push!(question_headers, sh)
                push!(col_specs, (kind=:score, qid=qid, header=sh, q_type=q_type))
            end
        end
    end

    detailed_entries = Tuple{String, Int64, Dict}[]  # (name, assn_id, entry)
    for (assn_key, entry) in pairs(grading_data)
        string(assn_key) == "feedback-templates" && continue
        isa(entry, Dict) || continue
        assn_id = try
            Int64(assn_key isa Integer ? assn_key : parse(Int64, string(assn_key)))
        catch
            continue
        end
        name = string(get(entry, "name", ""))
        push!(detailed_entries, (name, assn_id, entry))
    end
    sort!(detailed_entries; by = x -> (lowercase(x[1]), x[2]))

    email_by_name = Dict{String, String}()
    if roster_has_email(students_table) && haskey(students_table, :Student)
        for (rname, email) in zip(students_table.Student, students_table.Email)
            (ismissing(email) || email === nothing) && continue
            es = strip(string(email))
            isempty(es) && continue
            email_by_name[string(rname)] = es
        end
    end
    has_email = !isempty(email_by_name)

    id_by_name = Dict{String, Any}()
    has_id = roster_has_id(students_table) && haskey(students_table, :Student)
    if has_id
        for (rname, id) in zip(students_table.Student, students_table.ID)
            (ismissing(id) || id === nothing) && continue
            id_by_name[string(rname)] = id
        end
    end

    drive_urls = lookup_student_drive_folder_urls(
        class_name,
        (name for (name, _, _) in detailed_entries),
    )
    has_drive = !isempty(drive_urls)

    detailed_headers = String["Student"]
    has_id && push!(detailed_headers, "ID")
    has_email && push!(detailed_headers, "Email")
    has_drive && push!(detailed_headers, "Google Drive")
    push!(detailed_headers, "assn_id")
    append!(detailed_headers, question_headers)
    push!(detailed_headers, "total")

    detailed_rows = Dict{String, Any}[]
    for (name, assn_id, entry) in detailed_entries
        q_by_id = Dict{String, Dict}()
        for q in get(entry, "questions", Any[])
            isa(q, Dict) && haskey(q, "id") || continue
            q_by_id[string(q["id"])] = q
        end
        row = Dict{String, Any}("Student" => name, "assn_id" => assn_id)
        if has_id
            row["ID"] = get(id_by_name, name, missing)
        end
        if has_email
            row["Email"] = get(email_by_name, name, missing)
        end
        if has_drive
            row["Google Drive"] = get(drive_urls, name, missing)
        end
        for spec in col_specs
            q = get(q_by_id, spec.qid, nothing)
            if spec.kind === :answer
                if isnothing(q)
                    row[spec.header] = "NA"
                else
                    row[spec.header] = _format_master_answer_cell(spec.q_type, get(q, "master_answer", nothing))
                end
            else
                pts = isnothing(q) ? nothing : get(q, "points", nothing)
                row[spec.header] = isa(pts, Number) ? pts : missing
            end
        end
        row["total"] = _entry_total_points(entry)
        push!(detailed_rows, row)
    end
    _write_csv_rows(detailed_path, detailed_headers, detailed_rows)

    # --- simplified scores CSV ---
    named_totals = Dict{String, Float64}()
    for (name, _, entry) in detailed_entries
        isempty(name) && continue
        tot = _entry_total_points(entry)
        isa(tot, Number) || continue
        named_totals[name] = Float64(tot)
    end

    scores_rows = Dict{String, Any}[]
    has_id = roster_has_id(students_table)
    has_section = roster_has_section(students_table)
    score_header = _canvas_assignment_column_name(master)
    if !isnothing(students_table) && haskey(students_table, :Student)
        roster_names = string.(students_table.Student)
        roster_ids = has_id ? students_table.ID : nothing
        roster_sections = has_section ? students_table.Section : nothing
        used = Set{String}()
        for (i, rname) in enumerate(roster_names)
            haskey(named_totals, rname) || continue
            push!(used, rname)
            row = Dict{String, Any}("Student" => rname, score_header => named_totals[rname])
            if has_id
                row["ID"] = roster_ids[i]
            end
            if has_section
                row["Section"] = roster_sections[i]
            end
            push!(scores_rows, row)
        end
        for name in sort(collect(keys(named_totals)); by=lowercase)
            name in used && continue
            row = Dict{String, Any}("Student" => name, score_header => named_totals[name])
            if has_id
                row["ID"] = missing
            end
            if has_section
                row["Section"] = missing
            end
            push!(scores_rows, row)
        end
    else
        for name in sort(collect(keys(named_totals)); by=lowercase)
            push!(scores_rows, Dict{String, Any}("Student" => name, score_header => named_totals[name]))
        end
    end

    sort!(scores_rows; by = r -> lowercase(string(r["Student"])))
    _write_canvas_scores_csv(
        scores_path,
        scores_rows,
        has_id,
        has_section,
        score_header,
        _assignment_max_points(master),
    )

    return (detailed_path, scores_path)
end

function _drive_url_for_student_name(name::AbstractString, urls_by_name)::Union{Nothing, String}
    isempty(urls_by_name) && return nothing
    exact = get(urls_by_name, String(name), nothing)
    exact !== nothing && return String(exact)
    key = sanitize_student_name(name)
    isempty(key) && return nothing
    for (n, url) in urls_by_name
        sanitize_student_name(string(n)) == key && return String(url)
    end
    return nothing
end

# Insert or fill the Google Drive column on an existing detailed CSV. Other cells are left as-is.
function update_detailed_csv_drive_links(path::String, urls_by_name)::Nothing
    isfile(path) || throw(ArgumentError("detailed CSV not found: $path"))
    table = CSV.File(path)
    existing_headers = String[string(n) for n in propertynames(table)]
    isempty(existing_headers) && return nothing
    ("Student" in existing_headers) || throw(ArgumentError(
        "detailed CSV is missing a Student column: $path"
    ))

    headers = copy(existing_headers)
    drive_col = "Google Drive"
    if !(drive_col in headers)
        insert_at = if "Email" in headers
            findfirst(isequal("Email"), headers) + 1
        elseif "ID" in headers
            findfirst(isequal("ID"), headers) + 1
        else
            findfirst(isequal("Student"), headers) + 1
        end
        insert!(headers, insert_at, drive_col)
    end

    rows = Dict{String, Any}[]
    for row in table
        d = Dict{String, Any}()
        for h in existing_headers
            d[h] = getproperty(row, Symbol(h))
        end
        url = _drive_url_for_student_name(string(get(d, "Student", "")), urls_by_name)
        if url !== nothing
            d[drive_col] = url
        elseif !haskey(d, drive_col)
            d[drive_col] = missing
        end
        push!(rows, d)
    end
    _write_csv_rows(path, headers, rows)
    return nothing
end

function _coerce_drive_folder_urls(raw)::Dict{String, String}
    urls = Dict{String, String}()
    isa(raw, AbstractDict) || return urls
    for (name, url) in raw
        ns = strip(string(name))
        us = strip(string(url))
        (isempty(ns) || isempty(us)) && continue
        urls[ns] = us
    end
    return urls
end

# After a Drive upload, add folder URLs to the already-written detailed CSV only.
function patch_detailed_csv_drive_links_after_upload(summary)::Nothing
    archive_path = get(STATE, "assn_archive_path", nothing)
    isa(archive_path, AbstractString) && isfile(archive_path) || return nothing
    urls = _coerce_drive_folder_urls(get(summary, "drive_folder_urls", nothing))
    isempty(urls) && return nothing
    path = detailed_scores_csv_path(String(archive_path))
    isfile(path) || return nothing
    update_detailed_csv_drive_links(path, urls)
    return nothing
end

function _resolve_workspace_source_file(raw)::Union{Nothing,String}
    isa(raw, AbstractString) || return nothing
    stripped = strip(String(raw))
    isempty(stripped) && return nothing
    rel = try
        resolve_under_workspace(stripped)
    catch
        return nothing
    end
    abs = abspath(rel)
    return isfile(abs) ? abs : nothing
end

function _preview_work_dir(source_path)::String
    abs_file = _resolve_workspace_source_file(source_path)
    return isnothing(abs_file) ? abspath(pwd()) : dirname(abs_file)
end

function _rel_under(root::String, path::String)::String
    return replace(relpath(abspath(path), abspath(root)), "\\" => "/")
end

function _cleanup_builder_preview_dir!()::Nothing
    preview_dir = get(STATE, "preview_dir", nothing)
    if isa(preview_dir, AbstractString) && isdir(preview_dir)
        try
            rm(preview_dir; force=true, recursive=true)
        catch
        end
    end
    STATE["preview_dir"] = nothing
    STATE["preview_work_dir"] = nothing
    STATE["preview_id"] = nothing
    STATE["question_preview_hash"] = nothing
    return nothing
end

function _ensure_builder_preview_dir!(; source_path=nothing)::Tuple{String,String,String}
    work_dir = _preview_work_dir(source_path)
    preview_dir = get(STATE, "preview_dir", nothing)
    stored_work = get(STATE, "preview_work_dir", nothing)
    if !(isa(preview_dir, AbstractString) && isdir(preview_dir)) || stored_work != work_dir
        if isa(preview_dir, AbstractString) && isdir(preview_dir)
            try
                rm(preview_dir; force=true, recursive=true)
            catch
            end
        end
        preview_dir = mktempdir(work_dir)
        STATE["preview_dir"] = preview_dir
        STATE["preview_work_dir"] = work_dir
        STATE["preview_id"] = string(rand(UInt64), base=16)
        STATE["question_preview_hash"] = nothing
    end
    preview_id = get(STATE, "preview_id", nothing)
    if !isa(preview_id, AbstractString) || isempty(String(preview_id))
        preview_id = string(rand(UInt64), base=16)
        STATE["preview_id"] = preview_id
    end
    return (String(preview_dir), String(preview_id), String(work_dir))
end

function _json_cache_key(obj)::String
    buf = IOBuffer()
    json_print(buf, obj)
    return string(hash(String(take!(buf))), base=16)
end

function _clear_full_preview_pages!(preview_dir::String)::Nothing
    for file_name in readdir(preview_dir)
        if startswith(file_name, "page-") && endswith(file_name, ".png")
            rm(joinpath(preview_dir, file_name); force=true)
        end
    end
    return nothing
end
