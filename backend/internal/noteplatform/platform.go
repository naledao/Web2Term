// Package noteplatform defines the platform values shared by the API and the standalone MCP.
package noteplatform

const (
	Windows = "windows"
	MacOS   = "macos"
	All     = "all"
)

func Valid(value string) bool {
	return value == Windows || value == MacOS || value == All
}
