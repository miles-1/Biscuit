module GenerateAssnFiles

using Random
using ..AssnStore
using ..JsonIO
using ..Commands

export generate_assn_files, validate_master_json, validate_master_json_file, sample_version_random_vars

### Make selection.json ###

function get_new_path_name(file::String, fragment::String="")::String
    return joinpath(dirname(file), replace(basename(file), ".json" => fragment))
end

### Validate master json ###

function _validation_error(path::String, message::String)::Nothing
    throw(ArgumentError("Invalid master json at $path: $message"))
end

_object_keys(obj::Dict) = Set{String}(String(k) for k in keys(obj))
_is_number(x) = isa(x, Number) && isfinite(Float64(x))
_is_nonnegative_number(x) = _is_number(x) && x >= 0
_is_positive_number(x) = _is_number(x) && x > 0
_is_integer(x) = isa(x, Integer)
_is_nonnegative_integer(x) = _is_integer(x) && x >= 0
_is_positive_integer(x) = _is_integer(x) && x > 0

function _require_allowed_and_required_keys(obj::Dict, path::String, allowed::Set{String}, required::Set{String})
    keys_set = _object_keys(obj)
    extras = sort!(collect(setdiff(keys_set, allowed)))
    missings = sort!(collect(setdiff(required, keys_set)))
    if !isempty(extras)
        _validation_error(path, "unsupported key(s): $(join(extras, ", ")).")
    end
    if !isempty(missings)
        _validation_error(path, "missing required key(s): $(join(missings, ", ")).")
    end
    return nothing
end

# Typst identifiers (hyphens allowed), minus the names markup scopes already bind.
const RANDOM_VAR_NAME_RE = r"^[A-Za-z_][A-Za-z0-9_-]*$"
const RESERVED_VAR_NAMES = Set(["BLANK", "TRAINING_DATA_NAME_BOXES"])

function _validate_random_vars(random_vars, path::String)::Nothing
    if !isa(random_vars, AbstractVector)
        _validation_error(path, "must be an array of random variable objects.")
    end
    seen = Set{String}()
    for (i, var_spec) in enumerate(random_vars)
        var_path = "$path[$i]"
        if !isa(var_spec, Dict)
            _validation_error(var_path, "must be an object with `name`, `type`, `min`, and `max`.")
        end
        allowed = Set(["name", "type", "min", "max", "digits", "length"])
        required = Set(["name", "type", "min", "max"])
        _require_allowed_and_required_keys(var_spec, var_path, allowed, required)

        name = var_spec["name"]
        if !isa(name, AbstractString) || !occursin(RANDOM_VAR_NAME_RE, name)
            _validation_error("$var_path.name", "must start with a letter or underscore and contain only letters, digits, `_`, or `-`.")
        end
        if name in RESERVED_VAR_NAMES
            _validation_error("$var_path.name", "`$name` is reserved.")
        end
        if name in seen
            _validation_error("$var_path.name", "`$name` is used by more than one random variable.")
        end
        push!(seen, name)
        var_path = "$path.$name"

        typ = get(var_spec, "type", nothing)
        if typ != "int" && typ != "float"
            _validation_error("$var_path.type", "must be either `int` or `float`.")
        end
        min_val = var_spec["min"]
        max_val = var_spec["max"]
        if !_is_number(min_val) || !_is_number(max_val)
            _validation_error(var_path, "`min` and `max` must be numbers.")
        end
        if min_val > max_val
            _validation_error(var_path, "`min` must be <= `max`.")
        end
        if typ == "int" && (!_is_integer(min_val) || !_is_integer(max_val))
            _validation_error(var_path, "for `type = int`, `min` and `max` must be integers.")
        end
        if typ == "int" && haskey(var_spec, "digits")
            _validation_error("$var_path.digits", "`digits` is only allowed when `type` is `float`.")
        end
        if typ == "float" && haskey(var_spec, "digits")
            digits = var_spec["digits"]
            if !_is_nonnegative_integer(digits)
                _validation_error("$var_path.digits", "must be a nonnegative integer.")
            end
        end
        if haskey(var_spec, "length") && !_is_positive_integer(var_spec["length"])
            _validation_error("$var_path.length", "must be a positive integer.")
        end
    end
    return nothing
end

# The builder's Default Points: per-question points for each type it covers (per statement for
# true/false). Questions still carry their own `points`; this only records the setting.
const DEFAULT_POINTS_TYPES = Set(["multiple_choice", "true_false", "fill_blank", "essay"])

function _validate_default_points(default_points, path::String)::Nothing
    if !isa(default_points, Dict)
        _validation_error(path, "must be an object mapping question types to points.")
    end
    _require_allowed_and_required_keys(default_points, path, DEFAULT_POINTS_TYPES, Set{String}())
    for (k, v) in default_points
        if !_is_nonnegative_number(v)
            _validation_error("$path.$k", "must be a nonnegative number.")
        end
    end
    return nothing
end

# Validate one rubric row (old `points` form or new `max` + score-key form) and return its max contribution.
function _validate_rubric_item(item, r_path::String)::Float64
    if !isa(item, Dict)
        _validation_error(r_path, "must be an object (legacy `points` form or `max` form).")
    end
    if !haskey(item, "desc") || !isa(item["desc"], AbstractString)
        _validation_error("$r_path.desc", "must be a string.")
    end
    has_points = haskey(item, "points")
    has_max = haskey(item, "max")
    if has_points && has_max
        _validation_error(r_path, "cannot include both `points` and `max`; use one rubric form per row.")
    end
    if !has_points && !has_max
        _validation_error(r_path, "must use the `points` form or the `max` form.")
    end

    if has_points
        extras = sort!(collect(setdiff(_object_keys(item), Set(["points", "desc"]))))
        if !isempty(extras)
            _validation_error(r_path, "unsupported key(s) for `points` form: $(join(extras, ", ")).")
        end
        pts = item["points"]
        if isa(pts, Number)
            if !_is_positive_number(pts)
                _validation_error("$r_path.points", "must be a positive number or an array of positive numbers.")
            end
            return Float64(pts)
        elseif isa(pts, AbstractVector)
            if isempty(pts) || !all(_is_positive_number, pts)
                _validation_error("$r_path.points", "must be a positive number or a non-empty array of positive numbers.")
            end
            return maximum(Float64.(pts))
        else
            _validation_error("$r_path.points", "must be a positive number or an array of positive numbers.")
        end
    end

    # New form: {desc, max, "0": "...", "<max>": "...", optional intermediate scores}
    if !_is_positive_number(item["max"])
        _validation_error("$r_path.max", "must be a positive number.")
    end
    max_f = Float64(item["max"])
    score_vals = Float64[]
    for (k, v) in pairs(item)
        ks = String(k)
        if ks == "desc" || ks == "max"
            continue
        end
        num = tryparse(Float64, ks)
        if isnothing(num)
            _validation_error(r_path, "unsupported key `$ks` (expected `desc`, `max`, or a numeric score key).")
        end
        if num < 0 || num > max_f + 1e-9
            _validation_error("$r_path.$ks", "score key must be between 0 and max ($max_f), inclusive.")
        end
        if !isa(v, AbstractString)
            _validation_error("$r_path.$ks", "must be a string description.")
        end
        push!(score_vals, num)
    end
    if length(score_vals) < 2
        _validation_error(r_path, "`max` form requires at least score keys for 0 and max, each with a description.")
    end
    if !any(s -> isapprox(s, 0.0; atol=1e-9, rtol=0.0), score_vals)
        _validation_error(r_path, "`max` form must include a `0` score key with a description.")
    end
    if !any(s -> isapprox(s, max_f; atol=1e-9, rtol=0.0), score_vals)
        _validation_error(r_path, "`max` form must include a score key equal to `max` ($max_f) with a description.")
    end
    return max_f
end

function _is_pick_object(obj)::Bool
    return isa(obj, Dict) && haskey(obj, "pick")
end

function _is_section_object(obj)::Bool
    return isa(obj, Dict) && haskey(obj, "section_title")
end

function _validate_optional_shuffle_flags(obj::Dict, path::String)::Nothing
    for key in ("shuffle_questions", "shuffle_answers")
        if haskey(obj, key) && !isa(obj[key], Bool)
            _validation_error("$path.$key", "must be a boolean.")
        end
    end
    return nothing
end

function _validate_question_object(q_obj, path::String)::Nothing
    if !isa(q_obj, Dict)
        _validation_error(path, "question must be an object.")
    end

    if !haskey(q_obj, "type")
        _validation_error(path, "question is missing required key `type`.")
    end
    q_type = q_obj["type"]
    if !isa(q_type, AbstractString) || !(q_type in ("essay", "fill_blank", "multiple_choice", "true_false"))
        _validation_error("$path.type", "must be one of `essay`, `fill_blank`, `multiple_choice`, or `true_false`.")
    end

    common_allowed = Set(["type", "points", "body", "correct_answer", "shuffle_questions", "shuffle_answers"])
    type_allowed = if q_type == "essay"
        union(common_allowed, Set(["rubric", "num_lines"]))
    elseif q_type == "fill_blank"
        union(common_allowed, Set(["rubric"]))
    else
        union(common_allowed, Set(["options"]))
    end
    _require_allowed_and_required_keys(q_obj, path, type_allowed, Set(["type", "body"]))

    if !isa(q_obj["body"], AbstractString)
        _validation_error("$path.body", "must be a string with valid typst markup.")
    end

    if haskey(q_obj, "points")
        if !_is_nonnegative_number(q_obj["points"])
            _validation_error("$path.points", "must be a nonnegative number.")
        end
    end

    if haskey(q_obj, "num_lines")
        if q_type != "essay"
            _validation_error("$path.num_lines", "is only allowed on `essay` questions.")
        end
        if !_is_nonnegative_integer(q_obj["num_lines"])
            _validation_error("$path.num_lines", "must be a nonnegative integer.")
        end
    end

    _validate_optional_shuffle_flags(q_obj, path)

    if q_type in ("essay", "fill_blank")
        if haskey(q_obj, "rubric")
            if !haskey(q_obj, "points")
                _validation_error("$path.rubric", "is only allowed when `points` is present.")
            end
            rubric = q_obj["rubric"]
            if !isa(rubric, AbstractVector)
                _validation_error("$path.rubric", "must be an array of rubric row objects.")
            end
            rubric_total = 0.0
            for (i, item) in enumerate(rubric)
                r_path = "$path.rubric[$i]"
                rubric_total += _validate_rubric_item(item, r_path)
            end
            if !isapprox(Float64(q_obj["points"]), rubric_total; atol=1e-9, rtol=0.0)
                _validation_error(path, "`points` must equal the rubric total ($rubric_total).")
            end
        end
    end

    if q_type == "essay" && haskey(q_obj, "correct_answer") && !isnothing(q_obj["correct_answer"]) && !isa(q_obj["correct_answer"], AbstractString)
        _validation_error("$path.correct_answer", "for essay questions, must be a string if provided.")
    end

    if q_type == "fill_blank"
        body = q_obj["body"]
        blank_count = length(collect(eachmatch(r"#BLANK", body)))
        if blank_count < 1
            _validation_error("$path.body", "for fill_blank questions, `#BLANK` must appear at least once.")
        end
        if haskey(q_obj, "correct_answer") && !isnothing(q_obj["correct_answer"])
            ans = q_obj["correct_answer"]
            if blank_count == 1
                if !isa(ans, AbstractString)
                    _validation_error("$path.correct_answer", "must be a string because the body has exactly one `#BLANK`.")
                end
            else
                if !isa(ans, AbstractVector) || length(ans) != blank_count || !all(a -> isa(a, AbstractString), ans)
                    _validation_error("$path.correct_answer", "must be an array of $blank_count strings because the body has $blank_count `#BLANK` markers.")
                end
            end
        end
    end

    if q_type in ("multiple_choice", "true_false")
        if !haskey(q_obj, "options")
            _validation_error("$path.options", "is required and must be a non-empty array of strings with valid typst markup.")
        end
        options = q_obj["options"]
        if !isa(options, AbstractVector) || isempty(options) || !all(o -> isa(o, AbstractString), options)
            _validation_error("$path.options", "must be a non-empty array of strings with valid typst markup.")
        end
    end

    # Missing or null `correct_answer` on MC/TF means participation credit (any answer → full points).
    if q_type == "multiple_choice" && haskey(q_obj, "correct_answer") && !isnothing(q_obj["correct_answer"])
        ans = q_obj["correct_answer"]
        n = length(q_obj["options"])
        if !_is_integer(ans) || ans < 0 || ans > n - 1
            _validation_error("$path.correct_answer", "must be an integer index between 0 and $(n - 1).")
        end
    end

    if q_type == "true_false" && haskey(q_obj, "correct_answer") && !isnothing(q_obj["correct_answer"])
        ans = q_obj["correct_answer"]
        n = length(q_obj["options"])
        if !isa(ans, AbstractVector)
            _validation_error("$path.correct_answer", "must be an array of unique valid indices (can be empty).")
        end
        if !all(_is_integer, ans)
            _validation_error("$path.correct_answer", "must contain only integer indices.")
        end
        if !all(a -> 0 <= a <= n - 1, ans)
            _validation_error("$path.correct_answer", "contains an index outside the valid range 0 to $(n - 1).")
        end
        if length(unique(ans)) != length(ans)
            _validation_error("$path.correct_answer", "must not contain duplicate indices.")
        end
    end

    return nothing
end

function _validate_pick_object(pick_obj, path::String)::Nothing
    if !isa(pick_obj, Dict)
        _validation_error(path, "pick entry must be an object.")
    end
    _require_allowed_and_required_keys(
        pick_obj,
        path,
        Set(["pick", "questions", "shuffle_questions", "shuffle_answers"]),
        Set(["pick", "questions"]),
    )
    _validate_optional_shuffle_flags(pick_obj, path)
    pick_n = pick_obj["pick"]
    if !_is_integer(pick_n)
        _validation_error("$path.pick", "must be an integer between 1 and (#questions - 1).")
    end
    sub_questions = pick_obj["questions"]
    if !isa(sub_questions, AbstractVector)
        _validation_error("$path.questions", "must be an array of question objects.")
    end
    n = length(sub_questions)
    if n < 2
        _validation_error("$path.questions", "must contain at least 2 questions because `pick` chooses a strict subset.")
    end
    if !(1 <= pick_n <= n - 1)
        _validation_error("$path.pick", "must be between 1 and $(n - 1).")
    end
    for (i, sub_q) in enumerate(sub_questions)
        sub_path = "$path.questions[$i]"
        if _is_pick_object(sub_q)
            _validation_error(sub_path, "pick objects cannot be nested.")
        end
        if _is_section_object(sub_q)
            _validation_error(sub_path, "sections are not allowed inside pick objects.")
        end
        _validate_question_object(sub_q, sub_path)
    end
    return nothing
end

function validate_master_json(master::Dict{String, Any})::Nothing
    allowed_top_level = Set([
        "assn_type",
        "title",
        "intro_content",
        "shuffle_questions",
        "shuffle_answers",
        "shuffle_sections",
        "version_count",
        "seed",
        "random_vars",
        "global_vars",
        "single_doc_export",
        "will_print_double_sided",
        "default_points",
        "questions",
    ])
    _require_allowed_and_required_keys(master, "root", allowed_top_level, Set(["assn_type", "title", "questions"]))

    assn_type = master["assn_type"]
    if !isa(assn_type, AbstractString) || !(assn_type in ("quiz", "worksheet", "exam"))
        _validation_error("root.assn_type", "must be one of \"quiz\", \"worksheet\", or \"exam\".")
    end
    title = master["title"]
    if !isa(title, AbstractString) || isempty(strip(title))
        _validation_error("root.title", "must be a non-empty string.")
    end
    if haskey(master, "intro_content") && !isa(master["intro_content"], AbstractString)
        _validation_error("root.intro_content", "should be a string with valid typst markup.")
    end
    _validate_optional_shuffle_flags(master, "root")
    if haskey(master, "shuffle_sections") && !isa(master["shuffle_sections"], Bool)
        _validation_error("root.shuffle_sections", "must be a boolean.")
    end
    if haskey(master, "version_count") && !_is_nonnegative_integer(master["version_count"])
        _validation_error("root.version_count", "must be a nonnegative integer.")
    end
    if haskey(master, "seed") && !_is_positive_integer(master["seed"])
        _validation_error("root.seed", "must be a positive integer.")
    end
    if haskey(master, "random_vars")
        _validate_random_vars(master["random_vars"], "root.random_vars")
    end
    if haskey(master, "default_points")
        _validate_default_points(master["default_points"], "root.default_points")
    end
    if haskey(master, "global_vars") && !isnothing(master["global_vars"]) && !isa(master["global_vars"], AbstractString)
        _validation_error("root.global_vars", "should be a string with valid typst code that gives a typst dictionary.")
    end
    if haskey(master, "single_doc_export") && !isa(master["single_doc_export"], Bool)
        _validation_error("root.single_doc_export", "must be a boolean.")
    end
    if haskey(master, "will_print_double_sided") && !isa(master["will_print_double_sided"], Bool)
        _validation_error("root.will_print_double_sided", "must be a boolean.")
    end

    questions = master["questions"]
    if !isa(questions, AbstractVector)
        _validation_error("root.questions", "must be an array.")
    end
    if isempty(questions)
        _validation_error("root.questions", "must not be empty.")
    end

    has_sections = any(_is_section_object, questions)
    has_non_sections = any(q -> !_is_section_object(q), questions)
    if has_sections && has_non_sections
        _validation_error("root.questions", "cannot mix section objects with direct question/pick entries.")
    end

    if has_sections
        for (i, section_obj) in enumerate(questions)
            sec_path = "root.questions[$i]"
            if !isa(section_obj, Dict)
                _validation_error(sec_path, "section entry must be an object.")
            end
            _require_allowed_and_required_keys(
                section_obj,
                sec_path,
                Set(["section_title", "intro_content", "questions", "shuffle_questions", "shuffle_answers"]),
                Set(["section_title", "questions"]),
            )
            _validate_optional_shuffle_flags(section_obj, sec_path)
            if !isa(section_obj["section_title"], AbstractString)
                _validation_error("$sec_path.section_title", "must be a string.")
            end
            if haskey(section_obj, "intro_content") && !isa(section_obj["intro_content"], AbstractString)
                _validation_error("$sec_path.intro_content", "should be a string with valid typst markup.")
            end
            sec_questions = section_obj["questions"]
            if !isa(sec_questions, AbstractVector)
                _validation_error("$sec_path.questions", "must be an array of question/pick entries.")
            end
            for (j, entry) in enumerate(sec_questions)
                entry_path = "$sec_path.questions[$j]"
                if _is_section_object(entry)
                    _validation_error(entry_path, "nested sections are not allowed.")
                elseif _is_pick_object(entry)
                    _validate_pick_object(entry, entry_path)
                else
                    _validate_question_object(entry, entry_path)
                end
            end
        end
    else
        for (i, entry) in enumerate(questions)
            entry_path = "root.questions[$i]"
            if _is_pick_object(entry)
                _validate_pick_object(entry, entry_path)
            else
                _validate_question_object(entry, entry_path)
            end
        end
    end
    return nothing
end

function validate_master_json_file(master_file::String)::Dict{String, Any}
    master = json_parsefile(master_file)
    if !isa(master, Dict)
        _validation_error("root", "top-level value must be a json object.")
    end
    master_dict = Dict{String, Any}(master)
    validate_master_json(master_dict)
    return master_dict
end

function _shuffle_config(node::Dict, parent::NamedTuple)
    shuffle_q = haskey(node, "shuffle_questions") ? Bool(node["shuffle_questions"]) : parent.shuffle_q
    shuffle_a = haskey(node, "shuffle_answers") ? Bool(node["shuffle_answers"]) : parent.shuffle_a
    return (; shuffle_q, shuffle_a)
end

function process_node(node::Dict, index::Int, is_key::Bool, rng::AbstractRNG, config::NamedTuple)
    local_config = _shuffle_config(node, config)
    if haskey(node, "questions")
        sub_questions = node["questions"]
        n = length(sub_questions)
        indices = collect(0:(n-1)) # 0-indexed for Typst

        if is_key
            processed_subs = [process_node(sub_questions[i+1], i, true, rng, local_config) for i in indices]
            return Dict("indx" => index, "questions" => processed_subs)
        else
            if haskey(node, "pick")
                pick_n = node["pick"]
                shuffle!(rng, indices)
                indices = indices[1:pick_n]
                if !local_config.shuffle_q sort!(indices) end
            else
                if local_config.shuffle_q shuffle!(rng, indices) end
            end
            
            processed_subs = [process_node(sub_questions[i+1], i, false, rng, local_config) for i in indices]
            return Dict("indx" => index, "questions" => processed_subs)
        end
    
    else
        if is_key
            return index
        else
            res = Dict{String, Any}()
            needs_dict = false

            if local_config.shuffle_a && get(node, "type", "") in ["multiple_choice", "true_false"]
                opts_len = haskey(node, "options") ? length(node["options"]) : length(get(node, "func_options", []))
                if opts_len > 0
                    permutation = shuffle(rng, collect(Int, 0:(opts_len-1)))
                    if any(permutation .!= 0:(opts_len-1))
                        res["option_permutation"] = permutation
                        needs_dict = true
                    end
                end
            end

            if needs_dict
                res["indx"] = index
                return res
            else
                return index
            end
        end
    end
end

# Top-level items are sections or pick banks (not a flat question list).
function _top_level_is_grouped(questions)::Bool
    return !isempty(questions) && all(q -> isa(q, AbstractDict) && haskey(q, "questions"), questions)
end

function _top_level_is_sections(questions)::Bool
    return !isempty(questions) && all(q -> isa(q, AbstractDict) && haskey(q, "section_title"), questions)
end

function process_top_level_questions(questions, is_key::Bool, rng::AbstractRNG, config::NamedTuple)
    n = length(questions)
    indices = collect(0:(n - 1))
    # `indx` on each selection node stays the master index, so the grader can
    # put a shuffled section back on its original question ids.
    if !is_key && get(config, :shuffle_sections, false) && _top_level_is_sections(questions)
        shuffle!(rng, indices)
    elseif !is_key && config.shuffle_q && !_top_level_is_grouped(questions)
        shuffle!(rng, indices)
    end
    return [process_node(questions[i + 1], i, is_key, rng, config) for i in indices]
end

function _sample_random_vars(random_vars::AbstractVector, rng::AbstractRNG)::Dict{String, Any}
    values = Dict{String, Any}()
    for spec in random_vars
        min_val = spec["min"]
        max_val = spec["max"]
        draw() = if spec["type"] == "int"
            rand(rng, Int(min_val):Int(max_val))
        else
            val = rand(rng) * (Float64(max_val) - Float64(min_val)) + Float64(min_val)
            round(val; digits=get(spec, "digits", 2))
        end
        # A var with `length` is an array of that many values, each drawn like the scalar version.
        values[spec["name"]] = haskey(spec, "length") ? [draw() for _ in 1:Int(spec["length"])] : draw()
    end
    return values
end

# Random values for student versions 0..count-1. They come from their own RNG stream, so adding or
# editing a random var does not change which questions or option orders a version gets.
function sample_version_random_vars(master::AbstractDict, count::Integer)::Vector{Dict{String, Any}}
    random_vars = get(master, "random_vars", Any[])
    rng = Xoshiro(get(master, "seed", 1234))
    return [_sample_random_vars(random_vars, rng) for _ in 1:count]
end

# `preview_kind` is "key" or "example" to render only that one version (example = student version 0).
function generate_selection_json(;
    master_file::String,
    output_dir::String,
    preview_kind::Union{Nothing, String}=nothing,
)::String
    master = json_parsefile(master_file)
    output_file = joinpath(output_dir, "selection.json")
    seed = get(master, "seed", 1234)
    rng = Xoshiro(seed)
    shuffle_q = Bool(get(master, "shuffle_questions", false))
    shuffle_a = Bool(get(master, "shuffle_answers", false))
    shuffle_sections = Bool(get(master, "shuffle_sections", false))
    version_count = get(master, "version_count", 1)
    if !isnothing(preview_kind)
        version_count = 1
    end
    has_random_vars = !isempty(get(master, "random_vars", Any[]))
    # The key shows version 0's values, so there is always at least one draw.
    version_values = sample_version_random_vars(master, max(version_count, 1))
    config = (; shuffle_q, shuffle_a, shuffle_sections)
    questions = master["questions"]
    key_version = Dict{String, Any}(
        "is_key" => true,
        "questions" => process_top_level_questions(questions, true, rng, config),
    )
    has_random_vars && (key_version["vars"] = version_values[1])
    student_versions = []
    for assn_id in 0:(version_count - 1)
        version = Dict{String, Any}(
            "assn_id" => assn_id,
            "questions" => process_top_level_questions(questions, false, rng, config),
        )
        has_random_vars && (version["vars"] = version_values[assn_id + 1])
        push!(student_versions, version)
    end
    versions = if preview_kind == "key"
        [key_version]
    elseif preview_kind == "example"
        student_versions[1:1]
    else
        Any[key_version, student_versions...]
    end
    selection = Dict("versions" => versions)
    open(output_file, "w") do f; json_print(f, selection) end
    if isnothing(preview_kind)
        println("Created: selection.json - $version_count student version(s) and 1 key")
    end
    return output_file
end

### Generate PDFs ###

function generate_pdf(;
    master_file::String,
    selection_file::String,
    single_doc_export::Bool,
    will_print_double_sided::Bool,
)::String
    if single_doc_export
        output_path = get_new_path_name(master_file, "_all_versions.pdf")
    else
        output_path = get_new_path_name(master_file, "_versions")
        if isdir(output_path)
            rm(output_path, recursive=true)
            println("The folder $output_path already existed, so it was deleted.")
        end
        mkdir(output_path)
    end
    typst_compile_assn(;
        master_file,
        selection_file,
        output_path,
        single_doc_export,
        will_print_double_sided,
    )
    println("Created: $(basename(output_path))")
    return output_path
end

### Generate json files from Typst

function generate_page_elements_json(; master_file::String, selection_file::String, output_dir::String)::Nothing
    query_output = typst_query_assn(; master_file, selection_file, label="page_elems")
    query_output = replace(query_output, r"\"([\d\.]+)pt\"" => s"\1")
    parsed_data = json_parse(query_output)
    output_file = joinpath(output_dir, "page_elements.json")
    open(output_file, "w") do f; json_print(f, parsed_data) end
    println("Created: page_elements.json")
    return nothing
end

### Main ###

function generate_assn_files(
    master_file_raw::String;
    class_csv_file::Union{Nothing, AbstractString}=nothing,
    output_name::Union{Nothing, AbstractString}=nothing,
)::Nothing
    @assert endswith(lowercase(master_file_raw), ".json") "`master_file` must be json file"
    master = validate_master_json_file(master_file_raw)
    single_doc_export = Bool(get(master, "single_doc_export", false))
    will_print_double_sided = Bool(get(master, "will_print_double_sided", true))
    
    master_file = abspath(master_file_raw)
    base_dir = dirname(master_file)
    stem = if output_name !== nothing && !isempty(strip(String(output_name)))
        strip(String(output_name))
    else
        first(splitext(basename(master_file_raw)))
    end
    assn_file = joinpath(base_dir, stem * ".assn")
    # One .assn holds a printing for its whole life; never replace one that already has scans.
    existing = assn_file_summary(assn_file)
    if existing["exists"]
        if haskey(existing, "error")
            throw(ArgumentError("$(stem).assn already exists and can't be read ($(existing["error"])). Pick a different name."))
        elseif existing["batch_count"] > 0
            throw(ArgumentError("$(stem).assn already has scanned work in it. Pick a different name."))
        end
    end

    mktempdir(base_dir) do temp_dir_raw
        temp_dir = abspath(temp_dir_raw)
        println("Created: $(replace(relpath(temp_dir), "\\" => "/"))")
        println("Added: master.json")
        if class_csv_file !== nothing && !isempty(strip(String(class_csv_file)))
            println("Added: $(basename(String(class_csv_file)))")
        end
        selection_file = generate_selection_json(; master_file, output_dir=temp_dir)
        generate_pdf(; master_file, selection_file, single_doc_export, will_print_double_sided)
        generate_page_elements_json(; master_file, selection_file, output_dir=temp_dir)
        open(joinpath(temp_dir, BATCHES_FILE), "w") do f
            json_print(f, new_batches())
        end
        create_archive(;
            archive_path=assn_file,
            master_file,
            json_dir=temp_dir,
            class_csv_file=class_csv_file,
        )
    end
    println("Created: $assn_file (no scans yet; Process Scans adds them)")
    note = sync_folder_note(assn_file)
    note === nothing || println(note)
    return nothing
end

end # module
