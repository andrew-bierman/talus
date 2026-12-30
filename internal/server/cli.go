package server

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

type cliUsageError struct {
	msg     string
	printed bool
}

func (e cliUsageError) Error() string {
	return e.msg
}

func usageError(msg string) error {
	return cliUsageError{msg: msg}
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
  backup      Create, list, verify, or restore backups of user data and job history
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

func backupUsageText() string {
	return strings.TrimLeft(`
Usage of backup:
  talus backup <subcommand> [options]

Subcommands:
  create   Write a backup of user.sqlite and the job history to <state>/backups
  list     List the backups in <state>/backups
  verify   Check a backup archive without restoring it
  restore  Replace user.sqlite with the copy in a backup archive

Run 'talus backup <subcommand> -h' for subcommand options.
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

// checkFlag defines an optional flag that turns on a check. An empty value is a
// usage error: a script's unset variable must not switch the check off.
func checkFlag(flags *flag.FlagSet, name, usage string) *string {
	value := new(string)
	flags.Func(name, usage, func(raw string) error {
		if *value = strings.TrimSpace(raw); *value == "" {
			return errors.New("value is empty")
		}
		return nil
	})
	return value
}

// runInterruptible cancels work on the first stop signal so its deferred
// cleanup can delete staged copies, which can be gigabytes. The process then
// ends by that same signal, so a shell loop around the command stops too. A
// second signal stops the process at once.
func runInterruptible(work func(context.Context) error) error {
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	signals := make(chan os.Signal, 1)
	for _, sig := range []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP} {
		if !signal.Ignored(sig) { // For example, under nohup.
			signal.Notify(signals, sig)
		}
	}
	defer signal.Stop(signals)
	go func() {
		select {
		case sig := <-signals:
			signal.Stop(signals)
			cancel(stopSignal{sig.(syscall.Signal)})
		case <-ctx.Done():
		}
	}()
	err := work(ctx)
	var stop stopSignal
	if err != nil && errors.As(context.Cause(ctx), &stop) {
		if syscall.Kill(os.Getpid(), stop.Signal) == nil {
			time.Sleep(time.Second) // Delivery is asynchronous.
		}
	}
	return err
}

type stopSignal struct{ syscall.Signal }

func (s stopSignal) Error() string { return "stopped by signal: " + s.String() }

// copyContext is io.Copy that stops between chunks once ctx is done,
// reusing a pooled 256 KiB buffer instead of allocating per 8 MiB chunk.
func copyContext(ctx context.Context, dst io.Writer, src io.Reader) (int64, error) {
	const chunk = 8 << 20
	bufPtr := largeCopyBufPool.Get().(*[]byte)
	defer largeCopyBufPool.Put(bufPtr)
	buf := *bufPtr

	var total int64
	var lr io.LimitedReader
	for {
		if err := ctx.Err(); err != nil {
			return total, err
		}
		lr.R = src
		lr.N = chunk
		n, err := io.CopyBuffer(dst, &lr, buf)
		total += n
		if err != nil {
			return total, err
		}
		if lr.N > 0 {
			return total, nil
		}
	}
}

func handleGroupHelp(groupName, usageText string, args []string, validSub func(string) bool, dispatchSubHelp func(string) error) (bool, error) {
	if len(args) == 0 {
		return true, usageError(strings.TrimRight(usageText, "\n"))
	}
	if isHelpArg(args[0]) {
		_, err := fmt.Fprint(os.Stdout, usageText)
		return true, err
	}
	if args[0] == "help" {
		if len(args) == 1 || isHelpArg(args[1]) || args[1] == "help" {
			_, err := fmt.Fprint(os.Stdout, usageText)
			return true, err
		}
		if len(args) == 2 && validSub(args[1]) {
			return true, dispatchSubHelp(args[1])
		}
		return true, usageError(fmt.Sprintf("unknown %s command %q\nRun 'talus %s --help' for usage.", groupName, strings.Join(args[1:], " "), groupName))
	}
	return false, nil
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
		return usageError("version takes no arguments")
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
			return usageError(fmt.Sprintf("unknown help topic %q\nRun 'talus --help' for usage.", strings.Join(args, " ")))
		}
		return run([]string{args[0], "-h"})
	case "pack", "collection", "backup":
		return run(append([]string{args[0], "help"}, args[1:]...))
	default:
		return usageError(fmt.Sprintf("unknown command %q\nRun 'talus --help' for usage.", args[0]))
	}
}
