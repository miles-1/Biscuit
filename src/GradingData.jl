module GradingData

"""
    GradingData

Builds the starting `grading_data.json` entries for scanned assignments, from what an assignment
file holds (`processed_assn_data.json`, `master.json`, `selection.json`, `page_elements.json`).
It reads only the store, so the server (opening a file for grading) and Process Scans (adding a
batch to a file whose grading has started) share it.
"""

using ..AssnStore
using ..JsonIO

export build_grading_data_from_store, score_from_answer

# Page height in pt of the printed assignment (US Letter); matches ProcessScans.pdf_height.
const PDF_HEIGHT = 792

function _read_required_json(store::Store, file_name::String)
    data = read_json(store, file_name)
    data === nothing && error("Expected file $file_name in the assignment file, none found")
    return data
end

function _name_from_processed_entry(processed_entry)::Union{Nothing, String}
    isa(processed_entry, AbstractDict) || return nothing
    raw = get(processed_entry, "name", nothing)
    isa(raw, AbstractString) || return nothing
    stripped = strip(String(raw))
    return isempty(stripped) ? nothing : stripped
end


function score_from_answer(
    q_type::String,
    detected_answer::Union{Integer,AbstractString,AbstractVector},
    correct_answer::Union{Nothing,Integer,AbstractString,AbstractVector},
    points::Real,
)::Float64
    # Missing/null correct_answer on MC/TF → participation credit.
    if isnothing(correct_answer)
        if q_type == "multiple_choice"
            return isa(detected_answer, Integer) ? Float64(points) : 0.0
        end
        if q_type == "true_false"
            @assert isa(detected_answer, AbstractVector) "`detected_answer` for true_false question was not a vector"
            return all(a -> isa(a, Bool), detected_answer) ? Float64(points) : 0.0
        end
        return 0.0
    end
    if q_type == "multiple_choice"
        return detected_answer == correct_answer ? points : 0.0
    end
    if q_type == "true_false"
        @assert isa(detected_answer, AbstractVector) "`detected_answer` for true_false question was not a vector"
        correct_count = 0
        for (i, ans) in enumerate(detected_answer)
            expected_true = (i - 1) ∈ correct_answer
            if ans === expected_true
                correct_count += 1
            end
        end
        !isempty(detected_answer) && correct_count == length(detected_answer) && return Float64(points)
        # At most 2 decimals; must match gradeTrueFalse in public/app-grade-questions.js
        # (Math.round(x * 100) / 100), which replaces this score once a grader touches it.
        return round((correct_count / length(detected_answer)) * points * 100, RoundNearestTiesUp) / 100
    end
    return 0.0
end


"""
    build_grading_data_from_store(store; assn_ids=nothing) -> Dict{Int64, Dict{String, Any}}

Fresh grading data (questions, detected answers, pre-graded scores, guessed names) for every
assignment in the store's `processed_assn_data.json`, or only for `assn_ids` when given. Reads the
store only.
"""
function build_grading_data_from_store(store::Store; assn_ids=nothing)::Dict{Int64, Dict{String, Any}}
    processed = _read_required_json(store, "processed_assn_data.json")
    master = _read_required_json(store, "master.json")
    selection = _read_required_json(store, "selection.json")
    page_elements = something(read_json(store, "page_elements.json"), Dict())
    wanted = assn_ids === nothing ? nothing : Set{Int64}(Int64(i) for i in assn_ids)
    grading_data = Dict{Int64, Dict{String, Any}}()

    function flatten_master_questions(questions::AbstractVector, path::String="")::Vector{Dict{String, Any}}
        results = Vector{Dict{String, Any}}()
        for (i, q) in enumerate(questions)
            indx0 = i - 1 # shifted for zero-indexing
            q_path = isempty(path) ? string(indx0) : string(path, ".", indx0)
            if isa(q, Dict) && haskey(q, "questions")
                append!(results, flatten_master_questions(q["questions"], q_path))
            else
                q["id"] = "q" * q_path
                push!(results, q)
            end
        end
        return results
    end

    function flatten_selection_questions(questions::AbstractVector, path::String="")::Vector{Dict{String, Any}}
        results = Vector{Dict{String, Any}}()
        for q in questions
            q_indx = if isa(q, Int64)
                q
            elseif isa(q, Dict)
                @assert haskey(q, "indx") "question dictionary missing indx field in selection json"
                get(q, "indx", -1)
            else
                error("question is neither int nor object in selection json")
            end
            q_path = isempty(path) ? string(q_indx) : string(path, ".", q_indx)
            if isa(q, Dict) && haskey(q, "questions")
                append!(results, flatten_selection_questions(q["questions"], q_path))
            elseif isa(q, Int64)
                push!(results, Dict("id" => "q" * q_path))
            else
                q["id"] = "q" * q_path
                push!(results, q)
            end
        end
        return results
    end

    function adjusted_correct_answer(master_q::Dict, version_node::Dict)
        master_ca = get(master_q, "correct_answer", nothing)
        if isnothing(master_ca)
            return nothing
        end
        q_type = String(master_q["type"])
        if q_type == "true_false"
            @assert isa(master_ca, AbstractVector) "master correct answer for true_false question must be a vector, got $(typeof(master_ca))"
            @assert all(_is_json_int, master_ca) "master correct answer for true_false question must be vector of integers, got $(typeof(master_ca))"
            master_ca = _as_int64_vector(master_ca)
        elseif q_type == "multiple_choice"
            @assert isa(master_ca, Integer) || _is_json_int(master_ca) "master correct answer for multiple_choice question must be integer, got $(typeof(master_ca))"
            master_ca = Int64(master_ca)
        end
        perm = get(version_node, "option_permutation", nothing)
        if isnothing(perm) || !isa(perm, AbstractVector)
            return master_ca
        end
        perm = Int64.(perm)
        if q_type == "multiple_choice"
            pos = findfirst(==(master_ca), perm)
            @assert !isnothing(pos) "correct answer index missing from permutation"
            return pos - 1 # convert to zero-indexing
        elseif q_type == "true_false"
            master_true = Set(master_ca)
            adjusted = Int64[]
            for (i, orig_indx) in enumerate(perm)
                if orig_indx in master_true
                    push!(adjusted, i - 1) # convert to zero-indexing
                end
            end
            return adjusted
        end
        return master_ca
    end

    function attach_master_answer!(q_entry::Dict, master_q::Dict, version_node::Dict)
        q_type = String(get(master_q, "type", ""))
        (q_type == "multiple_choice" || q_type == "true_false") || return
        nopts = if haskey(master_q, "options")
            length(master_q["options"])
        elseif haskey(master_q, "func_options")
            length(master_q["func_options"])
        else
            return
        end
        nopts > 0 || return
        perm = get(version_node, "option_permutation", nothing)
        identity = collect(0:(nopts - 1))
        if isnothing(perm) || !isa(perm, AbstractVector) || length(perm) != nopts
            perm = identity
        else
            perm = Int64.(perm)
        end
        # Omit identity permutations; readers treat missing as 0..n-1.
        if perm != identity
            q_entry["option_permutation"] = perm
        end
        ans = get(q_entry, "answer", nothing)
        if q_type == "multiple_choice"
            if ans == "unanswered" || ans == "unknown"
                q_entry["master_answer"] = ans
            elseif isa(ans, Integer)
                idx = Int64(ans) + 1
                @assert 1 <= idx <= nopts "MC answer index out of range"
                q_entry["master_answer"] = perm[idx]
            end
        elseif q_type == "true_false" && isa(ans, AbstractVector)
            selected = Vector{Any}(undef, nopts)
            fill!(selected, "unanswered")
            for (k, v) in enumerate(ans)
                selected[perm[k] + 1] = v
            end
            q_entry["master_answer"] = selected
        end
        return nothing
    end

    # make master lookup: key is question id, value is question
    @assert haskey(master, "questions") "master json is missing \"questions\" field"
    all_master_questions = flatten_master_questions(master["questions"])
    master_lookup = Dict{String, Dict}()
    for q in all_master_questions
        master_lookup[q["id"]] = q
    end
    # make selection lookup: key is assn index, value is version dictionary
    selection_lookup = Dict{Int64, Dict}()
    @assert haskey(selection, "versions") && isa(selection["versions"], AbstractVector) "selection json is missing \"versions\" field that is an array"
    for ver in selection["versions"]
        @assert isa(ver, Dict) "one version was not a dictionary in \"versions\" within selection json"
        # The answer-key entry has is_key=true and no assn_id; only student versions are graded.
        if Bool(get(ver, "is_key", false))
            continue
        end
        @assert haskey(ver, "assn_id") "student version in selection json is missing assn_id"
        @assert haskey(ver, "questions") "version in selection json is missing questions"
        selection_lookup[Int64(ver["assn_id"])] = ver
    end
    # collect information for version questions
    for (assn_id, processed_entry) in pairs(processed)
        assn_id_int = parse(Int64, assn_id)
        wanted === nothing || assn_id_int in wanted || continue
        assn_version = get(selection_lookup, assn_id_int, nothing)
        @assert !isnothing(assn_version) "assn version not found for assn id $assn_id"
        selection_version_all_questions = flatten_selection_questions(assn_version["questions"])
        processed_questions = begin
            @assert isa(processed_entry, AbstractDict) "processed_assn_data entry for assn id $assn_id must be an object"
            @assert haskey(processed_entry, "questions") "processed_assn_data entry for assn id $assn_id is missing `questions`"
            _pad_processed_questions_for_missing_pages(
                processed_entry["questions"],
                assn_id_int,
                page_elements,
            )
        end
        @assert length(selection_version_all_questions) == length(processed_questions) "discrepancy in number of questions between processed json and selection json for assn id $assn_id"
        # collect information from processed json and correct answer from master + selection jsons
        for (i, sel_ver_q) in enumerate(selection_version_all_questions)
            q_entry = processed_questions[i]
            @assert isa(q_entry, Dict) "found question in processed json that is not an object for assn id $assn_id"
            # Scan-internal fields: keep q_height for UI scroll positioning; drop the rest.
            delete!(q_entry, "bubble_densities")
            delete!(q_entry, "left_bubble_positions")
            q_id = q_entry["id"] = sel_ver_q["id"]
            @assert haskey(master_lookup, q_id) "master lookup expected to have key $q_id, but it is missing"
            master_q = master_lookup[q_id]
            ca = adjusted_correct_answer(master_q, sel_ver_q)
            if !isnothing(ca)
                q_entry["correct_answer"] = ca
            end
            attach_master_answer!(q_entry, master_q, sel_ver_q)
            is_without_points = !haskey(master_q, "points")
            is_pregraded = haskey(q_entry, "answer") && (
                (master_q["type"] == "multiple_choice" && (isa(q_entry["answer"], Integer) || q_entry["answer"] == "unanswered")) ||
                (master_q["type"] == "true_false" && all(i -> isa(i, Bool) || i == "unanswered", q_entry["answer"]))
            )
            if !is_without_points
                q_entry["max_points"] = master_q["points"]
            end
            if is_without_points || is_pregraded
                q_entry["is_graded"] = true
            end
            if is_pregraded && !is_without_points
                q_entry["points"] = score_from_answer(
                    master_q["type"],
                    q_entry["answer"],
                    ca,
                    master_q["points"],
                )
            end
        end
        # save questions for version
        entry = Dict{String, Any}("questions" => processed_questions)
        guessed = _name_from_processed_entry(processed_entry)
        if guessed !== nothing
            entry["name"] = guessed
            entry["name_guessed"] = true
        end
        grading_data[assn_id_int] = entry
    end
    return grading_data
end

function _pad_processed_questions_for_missing_pages(processed_questions, assn_id_int::Int64, page_elements)::Vector
    isa(processed_questions, AbstractVector) || return processed_questions
    pe = get(page_elements, string(assn_id_int), nothing)
    pe === nothing && return processed_questions
    by_page = Dict{Int64, Vector{Any}}()
    for q in processed_questions
        isa(q, AbstractDict) && haskey(q, "page") || continue
        push!(get!(() -> Any[], by_page, Int64(q["page"])), q)
    end
    out = Any[]
    for page in sort!(parse.(Int64, collect(keys(pe))))
        page_elems = get(pe, string(page), Dict())
        q_heights = get(page_elems, "q_heights", [])
        have = get(by_page, page, nothing)
        if have === nothing || isempty(have)
            have = Any[Dict{String, Any}("page" => page) for _ in q_heights]
        end
        # Questions on missing or unscanned pages have no scanned position, so grading and the
        # feedback PDFs fall back to where the question was printed.
        for (k, q) in enumerate(have)
            if isa(q, AbstractDict) && !haskey(q, "q_height") && k <= length(q_heights)
                q["layout_q_frac"] = Float64(q_heights[k][2]) / PDF_HEIGHT
            end
        end
        append!(out, have)
    end
    return out
end

end # module
