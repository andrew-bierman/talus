package server

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"
)

type cliUsageError struct {
	msg     string
	printed bool
}

func (e cliUsageError) Error() string {
	return e.msg
}

func isHelpArg(arg string) bool {
	return arg == "-h" || arg == "--help" || arg == "-help"
}

func isVersionArg(arg string) bool {
	return arg == "--version" || arg == "-version"
}

func rootUsageText() string {
	return strings.TrimLeft(`
Usage: talus <command> [options]

Commands:
  serve       Start the offline map, search, and trip-pack HTTP server
  import      Import a PMTiles archive or GeoJSON overlay into the library
  verify      Verify library archive checksums and active collection integrity
  pack        Build, slice, fetch, sign, verify, or search portable trip packs
  collection  Manage versioned collections (list, inspect, build, sign, stage, sync, activate, rollback)
  keygen      Generate an Ed25519 keypair for signing packs and collections
  openapi     Print the OpenAPI 3.1 specification as JSON
  version     Print the Talus version and build commit
  help        Show help for talus or a subcommand

Run 'talus <command> -h' for command-specific options.
`, "\n")
}

func packUsageText() string {
	return strings.TrimLeft(`
Usage of pack:
  talus pack <subcommand> [options]

Subcommands:
  build   Build a trip pack from a library archive and places GeoJSON
  slice   Slice a regional archive and places index to a bbox or GPX corridor
  fetch   Download and verify a trip pack from a manifest URL
  sign    Sign a verified trip pack manifest with an Ed25519 key
  verify  Verify trip pack checksums and optional Ed25519 signature
  find    Search a trip pack's offline SQLite place index

Run 'talus pack <subcommand> -h' for subcommand options.
`, "\n")
}

func collectionUsageText() string {
	return strings.TrimLeft(`
Usage of collection:
  talus collection <subcommand> [options]

Subcommands:
  list      List staged, active, and previous collections
  inspect   Inspect a collection's integrity and dependencies
  build     Build a versioned collection directory from a flat library
  sign      Sign a verified collection manifest with an Ed25519 key
  stage     Stage and verify a collection into the library
  sync      Transfer and stage a collection via rsync or resumable copy
  activate  Atomically promote a staged collection to active
  rollback  Atomically roll back to the previous collection

Run 'talus collection <subcommand> -h' for subcommand options.
`, "\n")
}

func parseCommandFlags(flags *flag.FlagSet, args []string) error {
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return flag.ErrHelp
		}
		return cliUsageError{msg: err.Error(), printed: true}
	}
	return nil
}

func runVersion(args []string) error {
	flags := flag.NewFlagSet("version", flag.ContinueOnError)
	flags.Usage = func() {
		fmt.Fprintln(flags.Output(), "Usage of version:")
		fmt.Fprintln(flags.Output(), "  Print the Talus version and build commit.")
	}
	if err := parseCommandFlags(flags, args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return cliUsageError{msg: "version takes no arguments"}
	}
	_, err := fmt.Fprintln(os.Stdout, formatVersion())
	return err
}

func runHelp(args []string) error {
	if len(args) == 0 || isHelpArg(args[0]) || args[0] == "help" {
		_, err := fmt.Fprint(os.Stdout, rootUsageText())
		return err
	}
	switch args[0] {
	case "import", "verify", "serve", "openapi", "keygen", "version":
		if len(args) > 1 {
			return cliUsageError{msg: fmt.Sprintf("unknown help topic %q\nRun 'talus --help' for usage.", strings.Join(args, " "))}
		}
		return run([]string{args[0], "-h"})
	case "pack":
		if len(args) == 1 {
			_, err := fmt.Fprint(os.Stdout, packUsageText())
			return err
		}
		if len(args) == 2 && isValidPackSubcommand(args[1]) {
			return run([]string{"pack", args[1], "-h"})
		}
		return cliUsageError{msg: fmt.Sprintf("unknown pack command %q\nRun 'talus pack --help' for usage.", strings.Join(args[1:], " "))}
	case "collection":
		if len(args) == 1 {
			_, err := fmt.Fprint(os.Stdout, collectionUsageText())
			return err
		}
		if len(args) == 2 && isValidCollectionSubcommand(args[1]) {
			return run([]string{"collection", args[1], "-h"})
		}
		return cliUsageError{msg: fmt.Sprintf("unknown collection command %q\nRun 'talus collection --help' for usage.", strings.Join(args[1:], " "))}
	default:
		return cliUsageError{msg: fmt.Sprintf("unknown command %q\nRun 'talus --help' for usage.", args[0])}
	}
}

func isValidPackSubcommand(sub string) bool {
	switch sub {
	case "build", "slice", "fetch", "sign", "verify", "find":
		return true
	default:
		return false
	}
}

func isValidCollectionSubcommand(sub string) bool {
	switch sub {
	case "list", "inspect", "sign", "build", "stage", "sync", "activate", "rollback":
		return true
	default:
		return false
	}
}
