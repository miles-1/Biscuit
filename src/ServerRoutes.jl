function _register_routes!()
    _ROUTES_REGISTERED[] && return

@websocket "/api/ws_generate" function(ws)
    for msg in ws
        data = json_parse(String(msg))
        master_file = data["master_file"]
        class_name = get(data, "class_name", nothing)
        output_name = get(data, "new_file_name", nothing)
        class_csv_file = nothing
        if isa(class_name, AbstractString) && !isempty(strip(class_name))
            class_csv_file = class_csv_path(class_name)
            if !isfile(class_csv_file)
                try
                    HTTP.WebSockets.send(ws, "Error: Class CSV not found for $(repr(class_name))\n")
                    HTTP.WebSockets.send(ws, "Done\n")
                catch
                end
                continue
            end
        end
        original_stdout = stdout
        rd, wr = redirect_stdout()
        
        reader_task = @async begin
            while !eof(rd)
                line = readline(rd)
                try
                    HTTP.WebSockets.send(ws, line * "\n")
                catch
                    break
                end
            end
        end
        
        try
            generate_assn_files(
                master_file;
                class_csv_file=class_csv_file,
                output_name=isa(output_name, AbstractString) ? output_name : nothing,
            )
            println("Done")
        catch e
            _print_friendly_error(e; bt=catch_backtrace())
            println("Done")
        finally
            redirect_stdout(original_stdout)
            close(wr)
            wait(reader_task)
        end
    end
end

@websocket "/api/ws_process" function(ws)
    for msg in ws
        data = json_parse(String(msg))
        tiff_file = String(get(data, "tiff_file", get(data, "scan_path", "")))
        non_biscuit = get(data, "non_biscuit", false) === true
        assn_file = String(get(data, "assn_file", ""))
        corrections = get(data, "corrections", Dict{String, Any}())
        rerun_last_batch = get(data, "rerun_last_batch", false) === true
        guess_remaining_names = get(data, "guess_remaining_names", false) === true

        if !is_scan_path(tiff_file)
            throw(ArgumentError("Scan path was provided but could not be found: $tiff_file"))
        end

        class_csv_file = nothing
        if non_biscuit
            class_name = get(data, "class_name", nothing)
            if isa(class_name, AbstractString) && !isempty(strip(class_name))
                class_csv_file = class_csv_path(class_name)
                if !isfile(class_csv_file)
                    try
                        HTTP.WebSockets.send(ws, "Error: Class CSV not found for $(repr(class_name))\n")
                        HTTP.WebSockets.send(ws, "Done\n")
                    catch
                    end
                    continue
                end
            end
        end

        original_stdout = stdout
        rd, wr = redirect_stdout()
        reader_task = @async begin
            while !eof(rd)
                line = readline(rd)
                try
                    HTTP.WebSockets.send(ws, line * "\n")
                catch
                    break
                end
            end
        end
        
        try
            if non_biscuit
                # A Non-Biscuit run writes a brand-new .assn, possibly over the open one.
                _close_assn_session!()
                process_non_biscuit_scans(
                    tiff_file;
                    pages_per_student=_required_positive_int(get(data, "pages_per_student", nothing), "Num Pages Per Student"),
                    total_points=_required_nonnegative_number(get(data, "total_points", nothing), "Total Points"),
                    assn_type=String(get(data, "assn_type", "")),
                    output_name=_optional_path(get(data, "new_file_name", nothing)),
                    class_csv_file=class_csv_file,
                )
            else
                endswith(lowercase(assn_file), ".assn") && isfile(assn_file) ||
                    throw(ArgumentError("Could not find the .assn file: $assn_file"))
                _same_path(STATE["processing_assn_path"], assn_file) &&
                    throw(ArgumentError("Process Scans is already adding scans to $(basename(assn_file))."))
                # Verify Scans' Finalize runs this while Verify has the file open; a grading
                # session on it refuses instead.
                _release_file_for_processing!(assn_file)
                # Name guessing uses the class's app-managed name reader, resolved from the
                # roster inside the archive, so the user never picks a file.
                namereader_file = nothing
                if get(data, "guess_names", false) === true
                    status = archive_roster_status(assn_file)
                    namereader_file = class_namereader_for_guessing(get(status, "class_name", nothing))
                    namereader_file === nothing && println(
                        "Skipping name guesses: no trained name reader for this assignment's class."
                    )
                end
                STATE["processing_assn_path"] = abspath(assn_file)
                try
                    process_scans(
                        tiff_file;
                        assn_file=assn_file,
                        corrections=corrections,
                        namereader_file=namereader_file,
                        rerun_last_batch=rerun_last_batch,
                        guess_remaining_names=guess_remaining_names,
                    )
                finally
                    STATE["processing_assn_path"] = nothing
                end
            end
            println("Done")
        catch e
            _print_friendly_error(e; bt=catch_backtrace())
            println("Done")
        finally
            redirect_stdout(original_stdout)
            close(wr)
            wait(reader_task)
        end
    end
end

@websocket "/api/ws_train_namereader" function(ws)
    stop_flag = Ref(false)
    save_on_stop = Ref(true)
    train_task = nothing
    original_stdout = stdout
    rd, wr = redirect_stdout()
    reader_task = @async begin
        while !eof(rd)
            line = readline(rd)
            try
                HTTP.WebSockets.send(ws, line * "\n")
            catch
                break
            end
        end
    end
    try
        for msg in ws
            data = json_parse(String(msg))
            if get(data, "cancel", false) == true
                stop_flag[] = true
                save_on_stop[] = false
                println("Cancel requested; stopping without saving.")
                flush(stdout)
                continue
            elseif get(data, "stop", false) == true
                stop_flag[] = true
                save_on_stop[] = true
                println("Stop requested; finishing this epoch and saving.")
                flush(stdout)
                continue
            end
            train_task === nothing || continue

            train_task = @async begin
                try
                    class_name = _required_class_name(get(data, "class_name", nothing))
                    fine_tune = get(data, "fine_tune", false) === true
                    handwriting_dir = class_name_images_dir(class_name)
                    isdir(handwriting_dir) || throw(ArgumentError(
                        "No stored handwriting for $(class_name) yet. Grade an assignment with a " *
                        "name line or name table and run Finish & Export to collect some."
                    ))
                    dest = class_namereader_path(class_name)
                    sidecar = class_namereader_sidecar_path(class_name)
                    background_dir = _optional_path(get(data, "background_dir", nothing))
                    bg = background_dir === nothing ? NameReader.background_training_dir() : background_dir

                    init_model = nothing
                    previous_split = nothing
                    if fine_tune
                        isfile(dest) || throw(ArgumentError(
                            "There is no name reader for $(class_name) to fine-tune yet; train one first."
                        ))
                        init_model = load_name_reader(dest).gallery.model
                        sidecar_data = NameReader.read_training_sidecar(sidecar)
                        if sidecar_data !== nothing
                            recorded = get(sidecar_data, "students", nothing)
                            isa(recorded, AbstractDict) && (previous_split = recorded)
                        end
                    end

                    println(fine_tune ? "Fine-tuning NameReader" : "Training NameReader")
                    println("  class: ", class_name)
                    println("  handwriting: ", handwriting_dir)
                    println("  backgrounds: ", bg)
                    println("  output: ", dest)
                    train_name_reader(
                        handwriting_dir;
                        background_dir=bg,
                        output_path=dest,
                        sidecar_path=sidecar,
                        init_model=init_model,
                        previous_split=previous_split,
                        epochs=fine_tune ? FINE_TUNE_EPOCHS : TRAIN_EPOCHS,
                        should_stop=() -> stop_flag[],
                        save_on_stop=() -> save_on_stop[],
                    )
                    println("Done")
                catch e
                    _print_friendly_error(e; bt=catch_backtrace())
                    println("Done")
                end
            end
        end
    finally
        stop_flag[] = true
        train_task !== nothing && wait(train_task)
        redirect_stdout(original_stdout)
        close(wr)
        wait(reader_task)
    end
end

@get "/api/list_files" function(req::HTTP.Request)
    query = HTTP.URIs.queryparams(HTTP.URI(req.target))
    req_dir = try
        resolve_under_workspace(get(query, "dir", "."))
    catch
        "."
    end
    entries = []
    # Add parent directory option if not at workspace root
    if req_dir != "."
        parent = dirname(req_dir)
        push!(entries, Dict("name" => "..", "is_dir" => true, "path" => parent == "." ? "." : parent))
    end
    for name in readdir(req_dir)
        if startswith(name, ".") continue end # skip hidden files
        path = req_dir == "." ? name : joinpath(req_dir, name)
        push!(entries, Dict("name" => name, "is_dir" => isdir(path), "path" => replace(path, "\\" => "/")))
    end
    return Dict("status" => "success", "current_dir" => req_dir, "entries" => entries)
end

# How many pages of the latest batch in a .assn Verify Scans would flag, read without unpacking
# the scans, so the UI can open Verify Scans straight away when something needs fixing.
@post "/api/scan_review_count" function(req::HTTP.Request)
    data = Oxygen.json(req)
    assn_file = get(data, "assn_file", "")
    if !isa(assn_file, AbstractString) || !endswith(lowercase(assn_file), ".assn") || !isfile(assn_file)
        return Dict("status" => "error", "message" => "Could not find .assn archive at: $assn_file")
    end
    try
        return with_store(assn_file) do store
            results = read_json(store, "annotated/scan_results.json")
            results === nothing && return Dict("status" => "error", "message" => "No scan results in $assn_file")
            results = _latest_batch_results(store, results)
            # Same rule as isVerifyPageComplete in app-verify.js (with no corrections yet).
            needs_review = count(results) do r
                get(r, "identified", false) !== true || get(r, "anchors_ok", true) === false
            end
            page_elements = something(read_json(store, "page_elements.json"), Dict())
            missing_with_questions = count(m -> m.n_questions > 0, _missing_layout_pages(results, page_elements))
            Dict(
                "status" => "success",
                "needs_review" => needs_review + missing_with_questions,
                "missing_pages" => missing_with_questions,
                "total" => length(results),
            )
        end
    catch e
        return Dict("status" => "error", "message" => sprint(showerror, e))
    end
end

# Open a .assn for grading (or Verify Scans). Nothing is unpacked: routes read from the open store
# and grading work is written straight back into it by /api/save_grading_data.
@post "/api/upload_grade_context" function(req::HTTP.Request)
    data = Oxygen.json(req)
    assn_file = get(data, "assn_file", "")
    ignore_open_elsewhere = get(data, "ignore_open_elsewhere", false) === true
    if !isa(assn_file, AbstractString) || isempty(strip(assn_file))
        return Dict("status" => "error", "message" => "`assn_file` is required and must be a non-empty .assn path.")
    elseif !endswith(lowercase(assn_file), ".assn")
        return Dict("status" => "error", "message" => "`assn_file` must point to a .assn file.")
    elseif !isfile(assn_file)
        return Dict("status" => "error", "message" => "Could not find .assn file at: $assn_file")
    elseif _same_path(STATE["processing_assn_path"], assn_file)
        return Dict("status" => "error", "message" => "Process Scans is adding scans to this file right now. Try again when it finishes.")
    end
    purpose = get(data, "purpose", "grading") == "verify" ? "verify" : "grading"
    # The current session (if any) stays open until the new file has opened; then
    # _start_assn_session! closes it.
    store = try
        open_store(assn_file)
    catch e
        msg = e isa OldAssnFormatError ? AssnStore.OLD_FORMAT_MESSAGE : sprint(showerror, e)
        return Dict("status" => "error", "message" => msg)
    end
    keep_open = false
    try
        batches = try
            read_batches(store)
        catch e
            return Dict("status" => "error", "message" => e isa ArgumentError ? e.msg : sprint(showerror, e))
        end
        if batch_count(batches) == 0
            return Dict("status" => "error", "message" => "This .assn has no scans yet. Run Process Scans first.")
        end
        if !ignore_open_elsewhere
            other_host = open_elsewhere_host(store)
            if other_host !== nothing
                return Dict(
                    "status" => "confirm_open_elsewhere",
                    "message" => "This file appears to be open on $(other_host). Opening it here as well can lose work.",
                    "host" => other_host,
                )
            end
        end
        saved_grading_data = something(read_json(store, "grading_data.json"), Dict())
        grading_data = try
            isempty(saved_grading_data) ? build_grading_data_from_store(store) : saved_grading_data
        catch e
            return Dict("status" => "error", "message" => "Could not build grading data: $e")
        end
        roster_status = try
            store_roster_status(store)
        catch
            nothing
        end
        _start_assn_session!(store, assn_file; purpose)
        keep_open = true
        return Dict(
            "status" => "success",
            "grading_data" => grading_data,
            "roster_status" => roster_status,
            "assn_file" => String(assn_file),
            "sync_note" => sync_folder_note(assn_file),
        )
    finally
        keep_open || close(store)
    end
end

@get "/api/get_students" function(req::HTTP.Request)
    if isnothing(_session_store())
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    roster = try
        _read_session_roster(; give_default=true)
    catch e
        return Dict("status" => "error", "message" => "Failed to read class roster CSV: $e")
    end
    if roster === nothing
        # Optional: archives without a class roster still allow free-text name assignment.
        return Dict("status" => "success", "students" => String[], "class_name" => nothing)
    end
    nt = roster.table
    if !haskey(nt, :Student)
        return Dict("status" => "error", "message" => "Class roster CSV is missing a `Student` column")
    end
    return Dict(
        "status" => "success",
        "students" => String.(nt.Student),
        "class_name" => roster.class_name,
    )
end

@get "/api/get_master_json" function(req::HTTP.Request)
    if isnothing(_session_store())
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    return Dict("master" => _read_from_store("master.json"))
end

@get "/api/get_scan_results" function(req::HTTP.Request)
    if isnothing(_session_store())
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    try
        store = _require_session_store()
        results = _read_from_store(store, "annotated/scan_results.json")
        latest = latest_batch(read_batches(store))
        batch = latest === nothing ? nothing : get(latest, "batch", nothing)
        latest_ids = latest === nothing ? Set{String}() : Set(string(i) for i in get(latest, "assn_ids", Any[]))
        # Verify Scans shows only the latest batch; assns from earlier batches can't be used again.
        processed = _read_from_store(store, "processed_assn_data.json"; give_default=true)
        taken = sort!([parse(Int64, k) for k in keys(processed) if !(k in latest_ids) && tryparse(Int64, k) !== nothing])
        return Dict(
            "status" => "success",
            "scan_results" => _latest_batch_results(store, results),
            "batch" => batch,
            "taken_assn_ids" => taken,
        )
    catch e
        return Dict("status" => "error", "message" => "Could not read scan results: $e")
    end
end

@get "/api/annotated_image/{dir}/{file}" function(req::HTTP.Request, dir::String, file::String)
    store = _session_store()
    if isnothing(store)
        return HTTP.Response(400, "Assignment archive is not configured.")
    end
    if !occursin(r"^[a-zA-Z0-9_]+$", dir) || !occursin(r"^[a-zA-Z0-9_\.]+$", file)
        return HTTP.Response(400, "Invalid path parameters.")
    end
    bytes = read_file(store, "annotated/$dir/$file")
    if bytes === nothing
        return HTTP.Response(404, "Annotated image not found: $dir/$file")
    end
    return HTTP.Response(200, _PNG_HEADERS, bytes)
end

# Annotated scans are stored as one PNG per page, named by page number (e.g.
# annotated/assn_<id>/0002.png). The client renders each page as its own image, so it first asks
# how many pages an assn has and which are missing from the scan, then requests the rest
# individually via the endpoint below.
@get "/api/annotated_page_count/{assn_id}" function(req::HTTP.Request, assn_id::String)
    store = _session_store()
    if isnothing(store)
        return HTTP.Response(400, "Assignment archive is not configured.")
    end
    if !occursin(r"^\d+$", assn_id)
        return HTTP.Response(400, "Invalid assn id: $assn_id")
    end
    scanned = _store_scanned_pages(store, assn_id)
    if isempty(scanned)
        return HTTP.Response(404, "Annotated scan not found for assn $assn_id")
    end
    layout = _layout_page_question_counts(_read_from_store(store, "page_elements.json"; give_default=true), assn_id)
    num_pages = max(isempty(scanned) ? 0 : maximum(scanned), isempty(layout) ? 0 : maximum(keys(layout)))
    missing_pages = setdiff(1:num_pages, scanned)
    return Dict("num_pages" => num_pages, "missing_pages" => missing_pages)
end

# Pages and question counts of every assignment version, so Verify Scans can tell which pages
# will be missing once its pending corrections are applied.
@get "/api/assn_page_layout" function(req::HTTP.Request)
    if isnothing(_session_store())
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    try
        page_elements = _read_from_store("page_elements.json"; give_default=true)
        layout = Dict(
            assn_id => Dict(string(p) => n for (p, n) in _layout_page_question_counts(page_elements, assn_id))
            for assn_id in keys(page_elements)
        )
        return Dict("status" => "success", "layout" => layout)
    catch e
        return Dict("status" => "error", "message" => "Could not read the page layout: $e")
    end
end

@get "/api/annotated_page_png/{assn_id}/{page}" function(req::HTTP.Request, assn_id::String, page::String)
    store = _session_store()
    if isnothing(store)
        return HTTP.Response(400, "Assignment archive is not configured.")
    end
    if !occursin(r"^\d+$", assn_id)
        return HTTP.Response(400, "Invalid assn id: $assn_id")
    end
    page_num = tryparse(Int, page)
    if isnothing(page_num) || page_num < 1
        return HTTP.Response(400, "Invalid page number: $page")
    end
    bytes = read_file(store, "annotated/assn_$assn_id/$(lpad(page_num, 4, '0')).png")
    if bytes === nothing
        return HTTP.Response(404, "Annotated page $page_num not found for assn $assn_id")
    end
    return HTTP.Response(200, _PNG_HEADERS, bytes)
end

# Kept out of grading_data.json because the client re-sends that whole file on every save.
# Cached in the store as answer_svgs.json.
@get "/api/answer_svgs" function(req::HTTP.Request)
    store = _session_store()
    if isnothing(store)
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    try
        processed_ids = Set(String.(collect(keys(_read_from_store(store, "processed_assn_data.json")))))
        cached = read_file(store, "answer_svgs.json")
        is_current = cached !== nothing &&
            processed_ids ⊆ Set(String.(get(json_parse(cached), "assn_ids", String[])))
        if !is_current
            cached = Vector{UInt8}(codeunits(json_string(_build_answer_svgs_from_store(store))))
            write_file!(store, "answer_svgs.json", cached)
        end
        return HTTP.Response(200, ["Content-Type" => "application/json"], cached)
    catch e
        return Dict("status" => "error", "message" => "Could not render correct answers:\n$(sprint(showerror, e))")
    end
end

# Auto-save target: the grading UI posts the whole of gradingData here a moment after each change
# (and with navigator.sendBeacon when the page unloads, which may send it as text/plain). The
# `assn_file` query parameter must name the open file, so a late save from a previous session can
# never land in a different .assn.
@post "/api/save_grading_data" function(req::HTTP.Request)
    store = _session_store()
    if isnothing(store)
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    query = HTTP.URIs.queryparams(HTTP.URI(req.target))
    target = get(query, "assn_file", nothing)
    if target !== nothing && !_same_path(target, STATE["assn_archive_path"])
        return Dict("status" => "error", "message" => "That grading session is no longer open.")
    end
    body = req.body
    parsed = try
        JSON3.read(body)
    catch e
        return Dict("status" => "error", "message" => "Grading data is not valid JSON: $(sprint(showerror, e))")
    end
    if !(parsed isa AbstractDict)
        return Dict("status" => "error", "message" => "Grading data must be a JSON object.")
    end
    try
        write_file!(store, "grading_data.json", body)
    catch e
        return Dict("status" => "error", "message" => "Failed to save work to the .assn file: $(sprint(showerror, e))")
    end
    # The page is unloading (sendBeacon): save, then let go of the file in the same request.
    get(query, "close", "") == "1" && _close_assn_session!()
    return Dict("status" => "success")
end

# Feedback templates saved in another .assn (e.g. an earlier batch of the same assignment).
# `same_master` tells the client whether question ids line up.
@post "/api/read_feedback_templates" function(req::HTTP.Request)
    data = Oxygen.json(req)
    assn_file = get(data, "assn_file", "")
    store = _session_store()
    if isnothing(store)
        return Dict("status" => "error", "message" => "No archive loaded")
    elseif !isa(assn_file, AbstractString) || !endswith(lowercase(assn_file), ".assn") || !isfile(assn_file)
        return Dict("status" => "error", "message" => "Select an existing .assn file.")
    end
    try
        return with_store(assn_file) do other
            gd = read_json(other, "grading_data.json")
            if isnothing(gd)
                return Dict("status" => "error", "message" => "That .assn has no saved grading work, so it has no feedback templates.")
            end
            templates = get(gd, "feedback-templates", Dict())
            isa(templates, AbstractDict) || (templates = Dict())
            other_master = read_json(other, "master.json")
            current_master = read_json(store, "master.json")
            same_master = !isnothing(other_master) && !isnothing(current_master) && other_master == current_master
            return Dict("status" => "success", "templates" => templates, "same_master" => same_master)
        end
    catch e
        msg = e isa OldAssnFormatError ? AssnStore.OLD_FORMAT_MESSAGE : sprint(showerror, e)
        return Dict("status" => "error", "message" => "Could not read templates: $msg")
    end
end

# Close the open .assn (used when leaving grading or Verify Scans). Work is already saved, so
# this only releases the open_by mark and the file.
@post "/api/close_grading_session" function(req::HTTP.Request)
    # With `assn_file` (sent when the page unloads), close only if that file is still the open one.
    target = get(HTTP.URIs.queryparams(HTTP.URI(req.target)), "assn_file", nothing)
    if target !== nothing && !_same_path(target, STATE["assn_archive_path"])
        return Dict("status" => "success", "message" => "That file is no longer open.")
    end
    was_open = !isnothing(_session_store())
    _close_assn_session!()
    return Dict("status" => "success", "message" => was_open ? "Closed." : "No grading session was open.")
end

# Same as close_grading_session; Verify Scans calls it when it is done with a file.
@post "/api/clear_archive_context" function(req::HTTP.Request)
    _close_assn_session!()
    return Dict("status" => "success")
end

# --- Managed classes (roster CSVs) ---

@get "/api/classes" function(req::HTTP.Request)
    try
        classes = list_classes()
        for cls in classes
            cls["has_namereader"] = class_namereader_for_guessing(get(cls, "class_name", nothing)) !== nothing
        end
        return Dict("status" => "success", "classes" => classes)
    catch e
        return Dict("status" => "error", "message" => "Failed to list classes: $e")
    end
end

@post "/api/classes" function(req::HTTP.Request)
    data = Oxygen.json(req)
    class_name = string(get(data, "class_name", ""))
    csv_text = get(data, "csv_text", nothing)
    source_csv = string(get(data, "source_csv", ""))
    try
        info = if isa(csv_text, AbstractString) && !isempty(csv_text)
            add_class_from_csv_text(class_name, csv_text)
        else
            add_class(class_name, source_csv)
        end
        return Dict("status" => "success", "class" => info)
    catch e
        return Dict("status" => "error", "message" => sprint(showerror, e))
    end
end

@post "/api/classes/delete" function(req::HTTP.Request)
    data = Oxygen.json(req)
    class_name = string(get(data, "class_name", ""))
    try
        delete_class(class_name)
        return Dict("status" => "success")
    catch e
        return Dict("status" => "error", "message" => sprint(showerror, e))
    end
end

@post "/api/classes/reveal" function(req::HTTP.Request)
    data = Oxygen.json(req)
    class_name = string(get(data, "class_name", ""))
    try
        path = class_csv_path(class_name)
        reveal_path_in_file_manager(path)
        return Dict("status" => "success", "path" => abspath(path))
    catch e
        return Dict("status" => "error", "message" => sprint(showerror, e))
    end
end

# Export detailed + simplified score CSVs next to the loaded .assn archive.
@post "/api/export_csv" function(req::HTTP.Request)
    archive_path = STATE["assn_archive_path"]
    if isnothing(_session_store()) || isnothing(archive_path)
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    try
        grading_data = _read_from_store("grading_data.json"; give_default=true)
        master = _read_from_store("master.json")
        students_table = nothing
        class_name = nothing
        try
            r = _read_session_roster(; give_default=true)
            if r !== nothing
                students_table = r.table
                class_name = r.class_name
            end
        catch
        end
        detailed_path, scores_path = export_score_csvs(;
            grading_data,
            master,
            students_table,
            archive_path,
            class_name,
        )
        return Dict(
            "status" => "success",
            "detailed_csv_path" => detailed_path,
            "scores_csv_path" => scores_path,
        )
    catch e
        return Dict("status" => "error", "message" => "Failed to export CSV: $e")
    end
end

# Live check of one feedback box (or template) as Typst markup.
@post "/api/check_typst_markup" function(req::HTTP.Request)
    data = Oxygen.json(req)
    text = string(get(data, "text", ""))
    try
        err = isempty(strip(text)) ? nothing : only(typst_check_markup([text]))
        return Dict("status" => "success", "error" => err)
    catch e
        return Dict("status" => "error", "message" => sprint(showerror, e))
    end
end

# Every saved feedback that would fail to evaluate in feedback.typ, so export can point at them.
@post "/api/check_feedback" function(req::HTTP.Request)
    if isnothing(_session_store())
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    try
        grading_data = _read_from_store("grading_data.json"; give_default=true)
        entries = Tuple{String,String,String}[]  # (assn_id, question_id, feedback)
        for (assn_key, entry) in pairs(grading_data)
            string(assn_key) == "feedback-templates" && continue
            isa(entry, AbstractDict) || continue
            questions = get(entry, "questions", nothing)
            isa(questions, AbstractVector) || continue
            for q in questions
                isa(q, AbstractDict) || continue
                fb = get(q, "feedback", nothing)
                (isa(fb, AbstractString) && !isempty(strip(fb))) || continue
                push!(entries, (string(assn_key), string(get(q, "id", "")), String(fb)))
            end
        end
        texts = unique(last.(entries))
        errors = Dict(zip(texts, typst_check_markup(texts)))
        invalid = Dict{String,Any}[]
        for (assn_id, question_id, fb) in entries
            err = errors[fb]
            isnothing(err) && continue
            push!(invalid, merge(Dict{String,Any}("assn_id" => assn_id, "question_id" => question_id), err))
        end
        sort!(invalid; by=e -> (something(tryparse(Int, e["assn_id"]), typemax(Int)), e["assn_id"]))
        return Dict("status" => "success", "invalid" => invalid)
    catch e
        return Dict("status" => "error", "message" => sprint(showerror, e))
    end
end

# Compile per-student feedback PDFs next to the loaded .assn. Typst needs real files, so the
# grading data and annotated scans are written to a scratch folder first.
@post "/api/export_feedback" function(req::HTTP.Request)
    store = _session_store()
    archive_path = STATE["assn_archive_path"]
    if isnothing(store) || isnothing(archive_path)
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    if !has_file(store, "grading_data.json")
        return Dict("status" => "error", "message" => "Missing grading_data.json; grade at least one question first.")
    end
    if isempty(list_files(store; prefix="annotated/"))
        return Dict("status" => "error", "message" => "Missing annotated scans folder.")
    end
    output_dir = joinpath(dirname(archive_path), first(splitext(basename(archive_path))) * "_feedback")
    try
        mktempdir() do work_dir
            export_files(store, work_dir; prefix="grading_data.json")
            export_files(store, work_dir; prefix="annotated/")
            compile_feedback_bundle(;
                grading_data_file=joinpath(work_dir, "grading_data.json"),
                annotated_scan_folder=joinpath(work_dir, "annotated"),
                output_dir,
            )
        end
        return Dict("status" => "success", "output_dir" => output_dir)
    catch e
        return Dict("status" => "error", "message" => "Failed to export feedback PDFs: $e")
    end
end

# Label the archive's saved name crops with the names grading settled on, then merge them
# into the class's app-managed training store.
@post "/api/export_name_training_data" function(req::HTTP.Request)
    store = _session_store()
    archive_path = STATE["assn_archive_path"]
    if isnothing(store) || isnothing(archive_path)
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    if !has_file(store, "processed_assn_data.json")
        return Dict("status" => "error", "message" => "Missing processed_assn_data.json.")
    end
    if !has_file(store, "grading_data.json")
        return Dict("status" => "error", "message" => "Missing grading_data.json; grade at least one question first.")
    end
    class_name = nothing
    try
        roster = _read_session_roster(; give_default=true)
        roster === nothing || (class_name = roster.class_name)
    catch
        # Handled as a missing class name below.
    end
    if class_name === nothing
        return Dict(
            "status" => "error",
            "message" => "This archive has no class roster CSV, so name training data has nowhere to go.",
        )
    end
    try
        result = mktempdir() do work_dir
            export_files(store, work_dir; prefix="processed_assn_data.json")
            export_files(store, work_dir; prefix="grading_data.json")
            has_crops = !isempty(list_files(store; prefix="name_crops/"))
            if has_crops
                export_files(store, work_dir; prefix="name_crops/")
            else
                # Older files have no saved crops; the name table is cut from the annotated scans.
                export_files(store, work_dir; prefix="annotated/")
            end
            annotated_scan_folder = joinpath(work_dir, "annotated")
            export_name_training_data(;
                processed_assn_data_file=joinpath(work_dir, "processed_assn_data.json"),
                grading_data_file=joinpath(work_dir, "grading_data.json"),
                archive_dir=work_dir,
                class_name=class_name,
                annotated_scan_folder=isdir(annotated_scan_folder) ? annotated_scan_folder : nothing,
            )
        end
        result === nothing && return Dict("status" => "success", "exported" => false)
        return Dict(
            "status" => "success",
            "exported" => result.added > 0,
            "class_name" => class_name,
            "output_dir" => result.images_dir,
            "added" => result.added,
            "skipped" => result.skipped,
            "students" => result.students,
            "class_registered" => isfile(class_csv_path(class_name)),
        )
    catch e
        return Dict("status" => "error", "message" => "Failed to store name training data: $e")
    end
end

# What the Name Recognition screen can offer for a class: what is stored, whether a
# .namereader exists, and how much of the store it has never seen.
@get "/api/class_name_data" function(req::HTTP.Request)
    query = HTTP.URIs.queryparams(HTTP.URI(req.target))
    class_name = _optional_path(get(query, "class_name", nothing))
    if class_name === nothing
        return Dict("status" => "error", "message" => "`class_name` is required.")
    end
    try
        summary = class_name_data_summary(class_name)
        summary["status"] = "success"
        return summary
    catch e
        return Dict("status" => "error", "message" => "Could not read name data for $(class_name): $e")
    end
end

# Every stored name image per student, for the Validate Data view.
@get "/api/class_name_images" function(req::HTTP.Request)
    query = HTTP.URIs.queryparams(HTTP.URI(req.target))
    class_name = _optional_path(get(query, "class_name", nothing))
    if class_name === nothing
        return Dict("status" => "error", "message" => "`class_name` is required.")
    end
    try
        listing = class_name_images_listing(class_name)
        listing["status"] = "success"
        return listing
    catch e
        return Dict("status" => "error", "message" => "Could not list name images for $(class_name): $(sprint(showerror, e))")
    end
end

@get "/api/class_name_image" function(req::HTTP.Request)
    query = HTTP.URIs.queryparams(HTTP.URI(req.target))
    try
        path = class_name_image_file(
            string(get(query, "class_name", "")),
            string(get(query, "student", "")),
            string(get(query, "file", "")),
        )
        # File names are content hashes, so a given URL always shows the same pixels.
        return HTTP.Response(200, ["Content-Type" => "image/png", "Cache-Control" => "max-age=3600"], read(path))
    catch e
        return HTTP.Response(404, sprint(showerror, e))
    end
end

@post "/api/class_name_image/delete" function(req::HTTP.Request)
    data = Oxygen.json(req)
    try
        delete_class_name_image!(
            string(get(data, "class_name", "")),
            string(get(data, "student", "")),
            string(get(data, "file", "")),
        )
        return Dict("status" => "success")
    catch e
        return Dict("status" => "error", "message" => sprint(showerror, e))
    end
end

@post "/api/class_name_image/reassign" function(req::HTTP.Request)
    data = Oxygen.json(req)
    try
        reassign_class_name_image!(
            string(get(data, "class_name", "")),
            string(get(data, "student", "")),
            string(get(data, "file", "")),
            string(get(data, "to_student", "")),
        )
        return Dict("status" => "success")
    catch e
        return Dict("status" => "error", "message" => sprint(showerror, e))
    end
end

# Batches and assns in a .assn, for the Create Assignment and Process Scans screens: whether a
# name would overwrite a file, and which batch a run will add.
@post "/api/assn_status" function(req::HTTP.Request)
    data = Oxygen.json(req)
    path = _optional_path(get(data, "assn_file", nothing))
    if path === nothing || !endswith(lowercase(path), ".assn")
        return Dict("status" => "error", "message" => "`assn_file` must be a .assn path.")
    end
    out = assn_status(path)
    out["status"] = "success"
    return out
end

# Class + name-reader context for a .assn path, used to offer name guessing
# and to flag a roster that has drifted from the app's copy.
@post "/api/archive_class_info" function(req::HTTP.Request)
    data = Oxygen.json(req)
    archive_file = _optional_path(get(data, "archive_file", nothing))
    if archive_file === nothing
        return Dict("status" => "error", "message" => "`archive_file` is required.")
    elseif !isfile(archive_file)
        return Dict("status" => "error", "message" => "Could not find archive at: $archive_file")
    end
    try
        status = archive_roster_status(archive_file)
        class_name = get(status, "class_name", nothing)
        namereader = class_namereader_for_guessing(class_name)
        status["status"] = "success"
        status["has_namereader"] = namereader !== nothing
        status["namereader_path"] = namereader
        return status
    catch e
        msg = e isa OldAssnFormatError ? AssnStore.OLD_FORMAT_MESSAGE : sprint(showerror, e)
        return Dict("status" => "error", "message" => "Could not read the archive's class roster: $msg")
    end
end

# Replace the roster inside a .assn with the app's copy.
@post "/api/archive_apply_app_roster" function(req::HTTP.Request)
    data = Oxygen.json(req)
    archive_file = _optional_path(get(data, "archive_file", nothing))
    if archive_file === nothing
        return Dict("status" => "error", "message" => "`archive_file` is required.")
    elseif !isfile(archive_file)
        return Dict("status" => "error", "message" => "Could not find archive at: $archive_file")
    end
    try
        status = if _same_path(STATE["assn_archive_path"], archive_file) && !isnothing(_session_store())
            apply_app_roster_to_store!(_session_store())
        else
            with_store(apply_app_roster_to_store!, archive_file)
        end
        status["status"] = "success"
        status["differs"] = false
        return status
    catch e
        msg = e isa OldAssnFormatError ? AssnStore.OLD_FORMAT_MESSAGE : sprint(showerror, e)
        return Dict("status" => "error", "message" => "Could not update the archive's roster: $msg")
    end
end

# Patch the roster in the .assn currently open for grading.
@post "/api/open_archive_apply_app_roster" function(req::HTTP.Request)
    store = _session_store()
    if isnothing(store)
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    try
        status = apply_app_roster_to_store!(store)
        status["status"] = "success"
        status["differs"] = false
        return status
    catch e
        return Dict("status" => "error", "message" => "Could not update the roster: $e")
    end
end

# One-time desktop OAuth using the shipped client; writes ~/.config/biscuit/google_drive_token.json.
@post "/api/authorize_google_drive" function(req::HTTP.Request)
    if !google_drive_client_available()
        return Dict(
            "status" => "error",
            "message" => "Shipped Google Drive client file not found at $(google_drive_client_path()).",
        )
    end
    try
        token_path = authorize_google_drive()
        return Dict(
            "status" => "success",
            "token_path" => token_path,
            "message" => "Google Drive authorized.",
        )
    catch e
        return Dict("status" => "error", "message" => "Google Drive authorization failed: $(_friendly_drive_error(e))")
    end
end

@get "/api/drive_credentials_status" function(req::HTTP.Request)
    token_path = google_drive_token_path()
    linked = google_drive_credentials_linked(token_path)
    client_ok = google_drive_client_available()
    has_student_email = false
    roster_present = false
    class_name = nothing
    if !isnothing(_session_store())
        try
            roster = _read_session_roster(; give_default=true)
            if roster !== nothing
                roster_present = true
                class_name = roster.class_name
                has_student_email = students_table_has_email(roster.table)
            end
        catch
            # Ignore roster read errors for status; upload path will surface them.
        end
    end
    missing = String[]
    !client_ok && push!(missing, "This app build is missing its Google Drive client file.")
    if !roster_present
        push!(missing, "No class roster CSV is in this assignment archive (select a class when creating the assignment).")
    end
    return Dict(
        "status" => "success",
        "linked" => linked,
        "needs_authorization" => client_ok && !linked,
        "client_available" => client_ok,
        "has_student_email" => has_student_email,
        "roster_present" => roster_present,
        "class_name" => class_name,
        "can_upload" => client_ok && roster_present,
        "missing" => missing,
        "token_path" => linked ? token_path : nothing,
    )
end

function _drive_upload_context(feedback_dir::AbstractString)
    archive_path = STATE["assn_archive_path"]
    token_path = google_drive_token_path()
    if isnothing(_session_store()) || isnothing(archive_path)
        return Dict("status" => "error", "message" => "No archive loaded")
    end
    if isempty(feedback_dir)
        return Dict("status" => "error", "message" => "feedback_dir is required")
    end
    if !isdir(feedback_dir)
        return Dict("status" => "error", "message" => "Feedback directory not found: $feedback_dir")
    end
    if !google_drive_credentials_linked(token_path)
        return Dict(
            "status" => "error",
            "message" => "Google Drive is not linked yet. Authorize when prompted, then try again.",
        )
    end
    master = try
        _read_from_store("master.json")
    catch e
        return Dict("status" => "error", "message" => "Could not read master.json: $e")
    end
    assn_type = string(get(master, "assn_type", ""))
    if !(assn_type in ("quiz", "worksheet", "exam"))
        return Dict(
            "status" => "error",
            "message" => "`master.json` must include assn_type \"quiz\", \"worksheet\", or \"exam\"",
        )
    end
    roster = try
        _read_session_roster(; give_default=true)
    catch e
        return Dict("status" => "error", "message" => "Failed to read class roster CSV: $e")
    end
    if roster === nothing
        return Dict(
            "status" => "error",
            "message" => "No class roster CSV in the assignment archive",
        )
    end
    students = roster.table
    if !haskey(students, :Student)
        return Dict(
            "status" => "error",
            "message" => "Class roster CSV must include a `Student` column",
        )
    end
    assn_name = first(splitext(basename(archive_path)))
    return Dict(
        "status" => "ok",
        "token_path" => String(token_path),
        "feedback_dir" => String(feedback_dir),
        "students" => students,
        "assn_type" => assn_type,
        "assn_name" => assn_name,
        "class_name" => roster.class_name,
    )
end

# Preview which feedback PDFs would overwrite an existing Drive file of the same assignment name.
@post "/api/drive_upload_preview" function(req::HTTP.Request)
    data = Oxygen.json(req)
    feedback_dir = string(get(data, "feedback_dir", ""))
    ctx = _drive_upload_context(feedback_dir)
    ctx["status"] != "ok" && return ctx
    try
        preview = preview_drive_upload_conflicts(
            ctx["token_path"],
            ctx["feedback_dir"],
            ctx["students"],
            ctx["assn_type"],
            ctx["assn_name"],
            ctx["class_name"],
        )
        return Dict("status" => "success", "preview" => preview)
    catch e
        return Dict("status" => "error", "message" => "Failed to preview Google Drive upload: $(_friendly_drive_error(e))")
    end
end

# Stream Google Drive upload logs + final summary over a websocket.
@websocket "/api/ws_upload_drive" function(ws)
    for msg in ws
        data = json_parse(String(msg))
        feedback_dir = string(get(data, "feedback_dir", ""))
        duplicate_policy = string(get(data, "duplicate_policy", "add_new"))
        ctx = _drive_upload_context(feedback_dir)
        if ctx["status"] != "ok"
            HTTP.WebSockets.send(ws, "Error: $(ctx["message"])\n")
            HTTP.WebSockets.send(ws, "Done\n")
            continue
        end

        original_stdout = stdout
        rd, wr = redirect_stdout()
        reader_task = @async begin
            while !eof(rd)
                line = readline(rd)
                try
                    HTTP.WebSockets.send(ws, line * "\n")
                catch
                    break
                end
            end
        end

        summary = nothing
        try
            summary = upload_feedback_pdfs(
                ctx["token_path"],
                ctx["feedback_dir"],
                ctx["students"],
                ctx["assn_type"],
                ctx["assn_name"],
                ctx["class_name"];
                duplicate_policy=duplicate_policy,
            )
            try
                patch_detailed_csv_drive_links_after_upload(summary)
            catch e
                println("Warning: could not add Google Drive links to the detailed CSV: $e")
            end
            println("SUMMARY:" * json_string(Dict(
                "status" => "success",
                "summary" => summary,
                "assn_type" => ctx["assn_type"],
                "assn_name" => ctx["assn_name"],
                "class_name" => ctx["class_name"],
            )))
            println("Done")
        catch e
            println("Error: $(_friendly_drive_error(e))")
            println("Done")
        finally
            redirect_stdout(original_stdout)
            close(wr)
            wait(reader_task)
        end
    end
end

# Kept for non-streaming callers; prefer ws_upload_drive for UI progress.
@post "/api/upload_feedback_drive" function(req::HTTP.Request)
    data = Oxygen.json(req)
    feedback_dir = string(get(data, "feedback_dir", ""))
    duplicate_policy = string(get(data, "duplicate_policy", "add_new"))
    ctx = _drive_upload_context(feedback_dir)
    ctx["status"] != "ok" && return ctx
    try
        summary = upload_feedback_pdfs(
            ctx["token_path"],
            ctx["feedback_dir"],
            ctx["students"],
            ctx["assn_type"],
            ctx["assn_name"],
            ctx["class_name"];
            duplicate_policy=duplicate_policy,
        )
        try
            patch_detailed_csv_drive_links_after_upload(summary)
        catch e
            @warn "Could not add Google Drive links to the detailed CSV" exception=e
        end
        return Dict(
            "status" => "success",
            "summary" => summary,
            "assn_type" => ctx["assn_type"],
            "assn_name" => ctx["assn_name"],
            "class_name" => ctx["class_name"],
        )
    catch e
        return Dict("status" => "error", "message" => "Failed to upload feedback to Google Drive: $(_friendly_drive_error(e))")
    end
end

# --- Master JSON & Assignment Builder Endpoints ---

@post "/api/validate_master_json" function(req::HTTP.Request)
    data = Oxygen.json(req)
    try
        if haskey(data, "path")
            raw_path = string(data["path"])
            if isempty(strip(raw_path))
                return Dict("status" => "error", "message" => "No file path provided.")
            end
            target_path = try
                resolve_under_workspace(raw_path)
            catch
                raw_path
            end
            if !isfile(target_path)
                return Dict("status" => "error", "message" => "File not found: $raw_path")
            end
            validate_master_json_file(target_path)
            return Dict("status" => "success", "message" => "master .json validated")
        elseif haskey(data, "master")
            master_dict = _normalize_json_types(data["master"])
            if !isa(master_dict, AbstractDict) && !isa(master_dict, Dict)
                return Dict("status" => "error", "message" => "Top-level value must be a JSON object.")
            end
            validate_master_json(Dict{String, Any}(string(k) => v for (k, v) in pairs(master_dict)))
            return Dict("status" => "success", "message" => "master .json validated")
        elseif haskey(data, "json_string")
            parsed = json_parse(string(data["json_string"]))
            if !isa(parsed, AbstractDict) && !isa(parsed, Dict)
                return Dict("status" => "error", "message" => "Top-level value must be a JSON object.")
            end
            validate_master_json(Dict{String, Any}(string(k) => v for (k, v) in pairs(parsed)))
            return Dict("status" => "success", "message" => "master .json validated")
        else
            return Dict("status" => "error", "message" => "Missing path or master data.")
        end
    catch e
        msg = sprint(showerror, e)
        msg = replace(msg, r"^ArgumentError:\s*" => "")
        return Dict("status" => "error", "message" => msg)
    end
end

@post "/api/cleanup_builder_preview" function(req::HTTP.Request)
    _cleanup_builder_preview_dir!()
    return Dict("status" => "success")
end

@post "/api/preview_master_json" function(req::HTTP.Request)
    data = Oxygen.json(req)
    master_dict = if haskey(data, "master")
        _normalize_json_types(data["master"])
    elseif haskey(data, "json_string")
        try
            json_parse(string(data["json_string"]))
        catch e
            return Dict("status" => "error", "message" => "Invalid JSON syntax: $(sprint(showerror, e))")
        end
    else
        return Dict("status" => "error", "message" => "Missing master json payload.")
    end

    if !isa(master_dict, AbstractDict) && !isa(master_dict, Dict)
        return Dict("status" => "error", "message" => "Master JSON must be a JSON object.")
    end
    master_data = Dict{String, Any}(string(k) => v for (k, v) in pairs(master_dict))

    # Validate before attempting rendering
    try
        validate_master_json(master_data)
    catch e
        msg = sprint(showerror, e)
        msg = replace(msg, r"^ArgumentError:\s*" => "")
        return Dict("status" => "error", "message" => msg)
    end

    return lock(PREVIEW_COMPILE_LOCK) do
        preview_dir, preview_id, work_dir = _ensure_builder_preview_dir!(; source_path=get(data, "source_path", nothing))
        _clear_full_preview_pages!(preview_dir)

        master_file_path = joinpath(preview_dir, "master.json")
        open(master_file_path, "w") do f
            json_print(f, master_data)
        end

        stderr_buf = IOBuffer()
        stdout_buf = IOBuffer()
        try
            selection_file = GenerateAssnFiles.generate_selection_json(;
                master_file=master_file_path,
                output_dir=preview_dir,
                preview_kind=get(data, "is_key", true) == true ? "key" : "example",
            )

            source_file = Commands.assn_typst_file()
            out_pattern = joinpath(preview_dir, "page-{p}.png")
            will_print_double_sided = Bool(get(master_data, "will_print_double_sided", true))
            work_abs = abspath(work_dir)

            args = [
                "compile",
                "--root", ".",
                "--input", "master=$(_rel_under(work_abs, master_file_path))",
                "--input", "selection=$(_rel_under(work_abs, selection_file))",
                "--input", "single_doc_export=true",
                "--input", "will_print_double_sided=$will_print_double_sided",
                "--ppi", "144",
                "-",
                _rel_under(work_abs, out_pattern),
            ]

            cmd = pipeline(
                Cmd(`typst $args`; dir=work_abs);
                stdin=source_file,
                stdout=stdout_buf,
                stderr=stderr_buf,
            )
            run(cmd)

            pages = Int[]
            for file_name in readdir(preview_dir)
                m = match(r"^page-(\d+)\.png$", file_name)
                if m !== nothing
                    push!(pages, parse(Int, m.captures[1]))
                end
            end
            sort!(pages)

            if isempty(pages)
                return Dict("status" => "error", "message" => "No pages were generated by Typst.")
            end

            return Dict(
                "status" => "success",
                "preview_id" => preview_id,
                "page_count" => length(pages),
                "pages" => pages,
            )
        catch e
            err_details = String(take!(stderr_buf))
            msg = if !isempty(strip(err_details))
                strip(err_details)
            else
                sprint(showerror, e)
            end
            return Dict("status" => "error", "message" => "Preview generation failed:\n" * msg)
        end
    end
end

@get "/api/preview_page/{preview_id}/{page}" function(req::HTTP.Request, preview_id::String, page::String)
    curr_id = get(STATE, "preview_id", nothing)
    preview_dir = get(STATE, "preview_dir", nothing)
    if isnothing(curr_id) || isnothing(preview_dir) || !isdir(preview_dir) || curr_id != preview_id
        return HTTP.Response(404, "Preview not found or expired.")
    end
    page_num = tryparse(Int, page)
    if isnothing(page_num) || page_num < 1
        return HTTP.Response(400, "Invalid page number.")
    end
    page_file = joinpath(preview_dir, "page-$page_num.png")
    if !isfile(page_file)
        return HTTP.Response(404, "Page $page_num not found.")
    end
    return HTTP.Response(200, [
        "Content-Type" => "image/png",
        "Cache-Control" => "no-store, no-cache, must-revalidate",
        "Pragma" => "no-cache",
    ], read(page_file))
end

@post "/api/preview_question" function(req::HTTP.Request)
    data = Oxygen.json(req)
    haskey(data, "question") || return Dict("status" => "error", "message" => "Missing question payload.")

    question_raw = _normalize_json_types(data["question"])
    if !isa(question_raw, AbstractDict)
        return Dict("status" => "error", "message" => "Question must be a JSON object.")
    end
    question = Dict{String, Any}(string(k) => v for (k, v) in pairs(question_raw))
    if !haskey(question, "type") || !haskey(question, "body")
        return Dict("status" => "error", "message" => "Question needs `type` and `body`.")
    end

    global_vars = get(data, "global_vars", nothing)
    if !isnothing(global_vars) && !isa(global_vars, AbstractString)
        return Dict("status" => "error", "message" => "`global_vars` must be a string or null.")
    end
    global_vars_str = isa(global_vars, AbstractString) ? String(global_vars) : ""

    seed = get(data, "seed", 1234)
    if !(isa(seed, Integer) && seed > 0)
        seed = 1234
    end
    is_key = Bool(get(data, "is_key", true))

    random_vars = _normalize_json_types(get(data, "random_vars", Any[]))
    random_values = try
        GenerateAssnFiles._validate_random_vars(random_vars, "random_vars")
        sample_version_random_vars(Dict{String, Any}("random_vars" => random_vars, "seed" => seed), 1)[1]
    catch e
        msg = replace(sprint(showerror, e), r"^ArgumentError:\s*" => "")
        return Dict("status" => "error", "message" => msg)
    end

    preview_payload = Dict{String, Any}(
        "question" => question,
        "global_vars" => isempty(strip(global_vars_str)) ? nothing : global_vars_str,
        "random_vars" => random_vars,
        "vars" => random_values,
        "is_key" => is_key,
    )
    payload_hash = _json_cache_key(preview_payload)

    return lock(PREVIEW_COMPILE_LOCK) do
        preview_dir, preview_id, work_dir = _ensure_builder_preview_dir!(; source_path=get(data, "source_path", nothing))
        svg_path = joinpath(preview_dir, "question.svg")
        if get(STATE, "question_preview_hash", nothing) == payload_hash && isfile(svg_path)
            return Dict(
                "status" => "success",
                "preview_id" => preview_id,
                "hash" => payload_hash,
                "cached" => true,
            )
        end

        preview_json = joinpath(preview_dir, "preview.json")
        open(preview_json, "w") do f
            json_print(f, preview_payload)
        end

        tmp_svg = joinpath(preview_dir, "question.tmp.svg")
        isfile(tmp_svg) && rm(tmp_svg; force=true)
        isdir(tmp_svg) && rm(tmp_svg; force=true, recursive=true)

        stderr_buf = IOBuffer()
        stdout_buf = IOBuffer()
        try
            typst_compile_question_preview(;
                preview_json=preview_json,
                output_svg=tmp_svg,
                work_dir=work_dir,
                stdout_io=stdout_buf,
                stderr_io=stderr_buf,
            )
            if !isfile(tmp_svg)
                return Dict("status" => "error", "message" => "Typst did not write a question SVG.")
            end
            mv(tmp_svg, svg_path; force=true)
            STATE["question_preview_hash"] = payload_hash
            return Dict(
                "status" => "success",
                "preview_id" => preview_id,
                "hash" => payload_hash,
                "cached" => false,
            )
        catch e
            isfile(tmp_svg) && rm(tmp_svg; force=true)
            isdir(tmp_svg) && rm(tmp_svg; force=true, recursive=true)
            err_details = String(take!(stderr_buf))
            msg = if !isempty(strip(err_details))
                strip(err_details)
            else
                sprint(showerror, e)
            end
            return Dict("status" => "error", "message" => "Question preview failed:\n" * msg)
        end
    end
end

@get "/api/preview_question/{preview_id}" function(req::HTTP.Request, preview_id::String)
    curr_id = get(STATE, "preview_id", nothing)
    preview_dir = get(STATE, "preview_dir", nothing)
    if isnothing(curr_id) || isnothing(preview_dir) || !isdir(preview_dir) || curr_id != preview_id
        return HTTP.Response(404, "Preview not found or expired.")
    end
    svg_file = joinpath(preview_dir, "question.svg")
    if !isfile(svg_file)
        return HTTP.Response(404, "Question preview not found.")
    end
    return HTTP.Response(200, [
        "Content-Type" => "image/svg+xml",
        "Cache-Control" => "no-store, no-cache, must-revalidate",
        "Pragma" => "no-cache",
    ], read(svg_file))
end

@post "/api/save_master_json" function(req::HTTP.Request)
    data = Oxygen.json(req)
    raw_path = string(get(data, "path", ""))
    if isempty(strip(raw_path))
        return Dict("status" => "error", "message" => "File path cannot be empty.")
    end
    if !endswith(lowercase(raw_path), ".json")
        raw_path = raw_path * ".json"
    end
    target_path = try
        resolve_under_workspace(raw_path)
    catch e
        return Dict("status" => "error", "message" => "Invalid save path: $(sprint(showerror, e))")
    end

    master_dict = _normalize_json_types(get(data, "master", Dict()))
    if !isa(master_dict, AbstractDict) && !isa(master_dict, Dict)
        return Dict("status" => "error", "message" => "Master JSON must be an object.")
    end
    master_data = Dict{String, Any}(string(k) => v for (k, v) in pairs(master_dict))
    try
        validate_master_json(master_data)
    catch e
        msg = sprint(showerror, e)
        msg = replace(msg, r"^ArgumentError:\s*" => "")
        return Dict("status" => "error", "message" => "Validation failed: $msg")
    end

    try
        mkpath(dirname(target_path))
        # Build the text first: opening the file empties it, so a failure here must come before that.
        json_text = sprint(json_print, master_data, 2)
        write(target_path, json_text)
        return Dict("status" => "success", "path" => target_path, "display_path" => raw_path)
    catch e
        return Dict("status" => "error", "message" => "Failed to write file: $(sprint(showerror, e))")
    end
end

@post "/api/load_master_json" function(req::HTTP.Request)
    data = Oxygen.json(req)
    raw_path = string(get(data, "path", ""))
    if isempty(strip(raw_path))
        return Dict("status" => "error", "message" => "File path cannot be empty.")
    end
    target_path = try
        resolve_under_workspace(raw_path)
    catch
        raw_path
    end
    if !isfile(target_path)
        return Dict("status" => "error", "message" => "File not found: $raw_path")
    end
    try
        master_dict = validate_master_json_file(target_path)
        return Dict("status" => "success", "master" => master_dict, "path" => raw_path)
    catch e
        msg = sprint(showerror, e)
        msg = replace(msg, r"^ArgumentError:\s*" => "")
        return Dict("status" => "error", "message" => msg)
    end
end

@get "/api/download_log" function(req::HTTP.Request)
    log_file = joinpath(config_dir(), "biscuit.log")
    if !isfile(log_file)
        return HTTP.Response(404, [
            "Content-Type" => "text/plain; charset=utf-8",
        ], "Log file not found at $log_file")
    end
    try
        content = read(log_file)
        headers = [
            "Content-Type" => "text/plain; charset=utf-8",
            "Content-Disposition" => "attachment; filename=\"biscuit.log\"",
            "Cache-Control" => "no-cache",
        ]
        return HTTP.Response(200, headers, content)
    catch e
        return HTTP.Response(500, [
            "Content-Type" => "text/plain; charset=utf-8",
        ], "Failed to read log file: $(sprint(showerror, e))")
    end
end

# Mounting at "/" also registers public/index.html at the empty path. HTTP treats
# that as GET /, so a second @get "/" only replaces it and warns.
staticfiles(joinpath(package_root(), "public"), "/")

    _ROUTES_REGISTERED[] = true
    return
end
