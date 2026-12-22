# Rewrites the module cache path in the licence-file lines of NOTICE to "$GOMODCACHE/".
#
# Only a line that starts with "Contents of probable licence file <cache path>/" is changed, and only
# that prefix, as a literal string: the licence texts themselves are never touched. The label is the
# one go-licence-detector writes; if it ever changes, paths stay absolute and the NOTICE check fails.
#
# The cache path comes from the GOMODCACHE_DIR environment variable (ENVIRON does no escape
# processing). It is cleaned lexically first, as Go cleans the module paths it reports: empty and
# "." elements are dropped and ".." removes the element before it. An empty path, or "/", changes
# nothing.

BEGIN {
	n = split(ENVIRON["GOMODCACHE_DIR"], elem, "/")
	depth = 0
	for (i = 1; i <= n; i++) {
		if (elem[i] == "" || elem[i] == ".") continue
		if (elem[i] == "..") { if (depth > 0) depth--; continue }
		kept[++depth] = elem[i]
	}
	cache = ""
	for (i = 1; i <= depth; i++) cache = cache "/" kept[i]
	label = "Contents of probable licence file "
	prefix = (cache == "") ? "" : label cache "/"
}

prefix != "" && substr($0, 1, length(prefix)) == prefix {
	$0 = label "$GOMODCACHE/" substr($0, length(prefix) + 1)
}

{ print }
