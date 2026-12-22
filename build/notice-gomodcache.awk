# Replaces each "<module cache path>/" in the input with "$GOMODCACHE/", as literal strings.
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
	prefix = ""
	for (i = 1; i <= depth; i++) prefix = prefix "/" kept[i]
	if (prefix != "") prefix = prefix "/"
}

{
	rest = $0
	out = ""
	while (prefix != "" && (pos = index(rest, prefix)) > 0) {
		out = out substr(rest, 1, pos - 1) "$GOMODCACHE/"
		rest = substr(rest, pos + length(prefix))
	}
	print out rest
}
